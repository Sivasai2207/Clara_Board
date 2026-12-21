/**
 * Running an operation: check who is asking and what they sent, read the board, run the
 * operation on a transaction, add the derived changes, and commit everything at once.
 *
 * A commit names the board version it was planned on, so two writers racing on the same
 * board never both win. The loser reads the board again and runs the operation again,
 * which re-checks every rule against what the winner did: two agents claiming the same
 * ticket end with one holder and one CLAIM_HELD, never two holders.
 */
import type { Env } from '../env.js';
import { fail, isClaraError } from '../errors.js';
import { archivePath, CONFIG_PATH, ticketPath } from '../format/paths.js';
import type { Board } from '../model/board.js';
import type { RepoReader } from '../model/changes.js';
import { parseActor } from '../model/ids.js';
import { describeIssues, schemaIssues } from '../model/schemas.js';
import type { Config, Event, Ticket } from '../model/types.js';
import type { LocalStore, Storage } from '../storage/types.js';
import type { Operation } from './define.js';
import { derive } from './derive.js';
import { type BoardCache, emptyBoard, loadBoard, loadConfig } from './load.js';
import { type Machine, type Plan, Transaction } from './tx.js';
import { recordUndo, type UndoFile } from './undo-store.js';

/** Everything an operation runs against. One session serves any number of operations. */
export interface Session {
  storage: Storage;
  env: Env;
  /** Machine-local state. Without it, undo is not available. */
  local?: LocalStore;
  /** The git checkout the board lives in, read for review. Without it, no diff is shown. */
  repo?: RepoReader;
  /** The machine this runs on, for what asks after its processes. */
  machine?: Machine;
  /** Keeps parsed files between operations. */
  cache?: BoardCache;
  /** Check every result against the operation's output schema. On in tests. */
  checkOutput?: boolean;
  /** Optional organization policy: resolve primary team from authoritative request snapshot. */
  resolveReportingTeam?(actor: string, date: string): string | null;
  /** Verified mapping from a stable organization identity to the historical author, if any. */
  ownsReportingActor?(actor: string): boolean;
  /** Only a global organization administrator may correct another person's time with a reason. */
  correctReportingTime?: boolean;
  /** Authoritative project roster in hosted organization mode; does not rewrite config. */
  organizationPeople?: readonly string[];
  /**
   * The run Clara started that the caller works in, from `CLARA_RUN` or `CLARA_PLAN_RUN`.
   * An agent in a run does not answer runs, accept notes or trust commands (D-157).
   */
  run?: string;
  /**
   * How the engine waits before a retry, and an operation that waits on something waits.
   * Tests pass one that does not wait, or one that moves a fake clock.
   */
  sleep?(ms: number): Promise<void>;
  /**
   * Told of each change once it is committed: the events it recorded and the settings it ran
   * under. The CLI, `clara serve` and `clara mcp` send the board's webhooks from here (SPEC
   * D14). It is not awaited, and nothing it does can fail the change, which is already saved.
   */
  committed?(change: Committed): void;
}

/** A change as it was committed, for `Session.committed`. */
export interface Committed {
  events: readonly Event[];
  config: Config;
}

export interface Result<O> {
  value: O;
  warnings: string[];
  events: Event[];
  /** The board version after the operation; the version it read when nothing changed. */
  version: string;
  changed: boolean;
}

/** How many times an operation runs before a lost race becomes a CONFLICT for the caller. */
export const MAX_ATTEMPTS = 5;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function hasLoneSurrogate(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return LONE_SURROGATE.test(value);
  if (depth > 32 || value === null || typeof value !== 'object') return false;
  for (const item of Object.values(value)) if (hasLoneSurrogate(item, depth + 1)) return true;
  return false;
}

function checkCaller(operation: Operation<never, unknown>, actor: string): void {
  const { kind } = parseActor(actor);
  if (kind === 'system') {
    throw fail(
      'INVALID_INPUT',
      '`system` is the name Clara gives its own automatic changes; nobody can act as it.',
      'Act as yourself: a person\'s name, or "agent:<name>".',
    );
  }
  if (operation.callers.includes(kind)) return;
  if (kind === 'agent') {
    throw fail(
      'PERSON_ONLY',
      `Only a person can ${operation.title.charAt(0).toLowerCase()}${operation.title.slice(1)}.`,
      'Ask a person on the team to do it, or leave a comment saying it is needed.',
      { operation: operation.name },
    );
  }
  throw fail(
    'AGENT_ONLY',
    `Only an agent can ${operation.title.charAt(0).toLowerCase()}${operation.title.slice(1)}.`,
    'Pass the agent with --as agent:<name>.',
    { operation: operation.name },
  );
}

function parseInput<I>(operation: Operation<I, unknown>, raw: unknown): I {
  if (hasLoneSurrogate(raw)) {
    throw fail(
      'INVALID_INPUT',
      'The input has broken text in it: a lone UTF-16 surrogate.',
      'Send text as valid UTF-8 or UTF-16.',
    );
  }
  const result = operation.input.safeParse(raw ?? {});
  if (result.success) return result.data;
  throw fail(
    'INVALID_INPUT',
    `${operation.name}: ${describeIssues(schemaIssues(result.error))}.`,
    'Fix those fields and try again. `clara help` describes every command and its options.',
    { operation: operation.name, issues: schemaIssues(result.error) },
  );
}

async function readBoard<I>(
  operation: Operation<I, unknown>,
  session: Session,
  input: I,
): Promise<Board> {
  if (operation.migratesBoard === true) {
    const version = await session.storage.version();
    const { config } = await loadConfig(session.storage, { allowOlder: true });
    return emptyBoard(version, config);
  }
  if (operation.createsBoard === undefined) return loadBoard(session.storage, session.cache);
  const version = await session.storage.version();
  if ((await session.storage.read(CONFIG_PATH)) !== null) {
    throw fail(
      'BOARD_EXISTS',
      'There is already a Clara board here.',
      'Use it as it is. `clara status` shows what is on it.',
    );
  }
  return emptyBoard(version, operation.createsBoard(input));
}

function firstLine(event: Event): string {
  const data = event.data ?? {};
  const subject = event.ticket ?? (typeof data.sprint === 'string' ? data.sprint : undefined);
  const verb =
    typeof data.to === 'string' && event.kind === 'moved'
      ? `moved to ${data.to}`
      : event.kind.replaceAll('_', ' ');
  return subject === undefined ? verb : `${subject} ${verb}`;
}

/** `clara: GEN-12 moved to in_review (agent:claude)` */
export function commitMessage(events: readonly Event[], actor: string): string {
  const first = events[0];
  if (first === undefined) return `clara: update (${actor})`;
  const more = events.length > 1 ? ` and ${events.length - 1} more` : '';
  return `clara: ${firstLine(first)}${more} (${actor})`;
}

/** Reads the files an undo record needs, and fails the attempt if any moved on since the read. */
async function snapshot(
  storage: Storage,
  files: readonly { path: string; expected: string | null; after: string | null }[],
): Promise<UndoFile[] | undefined> {
  const out: UndoFile[] = [];
  for (const file of files) {
    const current = await storage.read(file.path);
    if ((current?.tag ?? null) !== file.expected) return undefined;
    out.push({ path: file.path, before: current?.content ?? null, after: file.after });
  }
  return out;
}

/**
 * The result as the commit leaves the board. Clara's own changes run after the operation
 * (D-014): the checks approving what `complete` handed in, an epic following its tickets. A
 * ticket the result carries is the one being written, with the `updated` time written with it,
 * so the caller is never told a ticket is in review in the same breath as Clara approves it.
 */
function asCommitted<O>(value: O, tx: Transaction, plan: Plan): O {
  const carried = (value as { ticket?: unknown } | null | undefined)?.ticket;
  if (typeof carried !== 'object' || carried === null) return value;
  const id = (carried as { id?: unknown }).id;
  if (typeof id !== 'string') return value;
  const now = tx.touchedTickets().get(id)?.ticket ?? (carried as Ticket);
  const paths = new Set([ticketPath(id), archivePath(id)]);
  const written = plan.files.some((file) => file.after !== null && paths.has(file.path));
  return { ...value, ticket: { ...carried, ...now, ...(written ? { updated: tx.ts } : {}) } };
}

/**
 * Tells the session of a committed change. The change is saved whatever the listener does, so
 * a listener that throws is not let undo the answer: it reports its own trouble, and a mistake
 * in one must not turn a saved change into an error the caller would try again.
 */
function tell(session: Session, change: Committed): void {
  try {
    session.committed?.(change);
  } catch {
    // See above: the caller is told what happened to the board, which is that it changed.
  }
}

/**
 * Runs one operation as `actor` with untrusted `raw` input. Throws a ClaraError for every
 * refusal; anything else that escapes is a bug.
 */
export async function execute<I, O>(
  operation: Operation<I, O>,
  session: Session,
  actor: string,
  raw: unknown,
): Promise<Result<O>> {
  checkCaller(operation as Operation<never, unknown>, actor);
  const input = parseInput(operation, raw);
  const sleep = session.sleep ?? wait;

  for (let attempt = 1; ; attempt++) {
    const board = await readBoard(operation, session, input);
    const tx = new Transaction({
      board,
      storage: session.storage,
      env: session.env,
      actor,
      cache: session.cache,
      local: session.local,
      ...(session.repo === undefined ? {} : { repo: session.repo }),
      ...(session.machine === undefined ? {} : { machine: session.machine }),
      ...(session.run === undefined ? {} : { run: session.run }),
      sleep,
      ...(session.resolveReportingTeam
        ? { resolveReportingTeam: session.resolveReportingTeam }
        : {}),
      ...(session.ownsReportingActor ? { ownsReportingActor: session.ownsReportingActor } : {}),
      ...(session.correctReportingTime ? { correctReportingTime: true } : {}),
      ...(session.organizationPeople ? { organizationPeople: session.organizationPeople } : {}),
    });
    if (!operation.readOnly) await tx.followLog();
    let value = await operation.run(tx, input);
    if (session.checkOutput) {
      const checked = operation.output.safeParse(value);
      if (!checked.success) {
        throw fail(
          'INTERNAL',
          `${operation.name} returned a result that does not match its schema: ${describeIssues(schemaIssues(checked.error))}.`,
          'This is a bug in Clara.',
        );
      }
    }

    if (operation.readOnly) {
      if (tx.touched) {
        throw fail(
          'INTERNAL',
          `${operation.name} is read-only but changed the board.`,
          'This is a bug in Clara.',
        );
      }
      return { value, warnings: tx.warnings, events: [], version: board.version, changed: false };
    }

    await derive(tx);
    const plan = tx.plan();
    value = asCommitted(value, tx, plan);
    if (plan.changes.length === 0) {
      return { value, warnings: tx.warnings, events: [], version: board.version, changed: false };
    }
    if (tx.events.length === 0) {
      throw fail(
        'INTERNAL',
        `${operation.name} changed files without recording an event.`,
        'This is a bug in Clara: every change to the board is in the activity log.',
      );
    }

    const undoable = tx.isPerson && session.local !== undefined && operation.undoable !== false;
    const before = undoable ? await snapshot(session.storage, plan.files) : [];
    try {
      if (before === undefined) {
        throw fail('CONFLICT', 'The board changed while this ran.', 'Run the command again.');
      }
      const { version } = await session.storage.commit(
        plan.changes,
        commitMessage(tx.events, actor),
        board.version,
      );
      if (undoable && session.local !== undefined && before.length > 0) {
        await recordUndo(session.local, {
          op: operation.name,
          actor,
          ts: tx.ts,
          events: tx.events.map((event) => event.id),
          files: before,
        });
      }
      await tx.runHooks();
      tell(session, { events: tx.events, config: board.config });
      return { value, warnings: tx.warnings, events: tx.events, version, changed: true };
    } catch (error) {
      if (!isClaraError(error) || error.code !== 'CONFLICT' || attempt >= MAX_ATTEMPTS) throw error;
      await sleep(2 ** attempt * 10 + Math.floor(session.env.random.next() * 20));
    }
  }
}
