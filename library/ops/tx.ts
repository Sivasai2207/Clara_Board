/**
 * A transaction is what an operation works on. It starts from a board read at one version,
 * keeps every change in memory, and turns them into one storage commit at the end. Nothing
 * is written while an operation runs, so an operation that throws leaves no trace.
 *
 * The clock is read once, when the transaction starts: every event and timestamp an
 * operation writes carries the same moment.
 */
import type { Env } from '../env.js';
import { isoDate, isoSeconds } from '../env.js';
import { closest, fail, isClaraError } from '../errors.js';
import { serializeConfig, serializeView } from '../format/config.js';
import { logPathFor, serializeEvent } from '../format/events.js';
import {
  ARCHIVE_DIR,
  agentPath,
  archivePath,
  CONFIG_PATH,
  nameIn,
  releasePath,
  sprintPath,
  TICKETS_DIR,
  ticketPath,
  viewPath,
} from '../format/paths.js';
import { serializeAgent, serializeRelease, serializeSprint } from '../format/records.js';
import { parseTicket, serializeTicket } from '../format/ticket.js';
import type { LoadedLog } from '../log/log.js';
import { highestAllocated, loadLog, makeEvent, newestLoggedId } from '../log/log.js';
import type { Board, TicketLookup } from '../model/board.js';
import type { RepoReader } from '../model/changes.js';
import {
  normalizeSprintId,
  normalizeTicketId,
  parseActor,
  splitTicketId,
  sprintNumber,
  ticketId,
  ticketNumber,
} from '../model/ids.js';
import type {
  ActorKind,
  AgentProfile,
  Config,
  Event,
  EventKind,
  Release,
  Sprint,
  Ticket,
  View,
} from '../model/types.js';
import type { Change, LocalStore, Storage } from '../storage/types.js';
import type { BoardCache } from './load.js';

/** The machine the caller runs on, where processes can be asked after: a Node-only edge. */
export interface Machine {
  host: string;
  /** Whether a process with this id is running. */
  alive(pid: number): boolean;
}

export interface TransactionContext {
  board: Board;
  storage: Storage;
  env: Env;
  /** Who is acting: `sherwin`, `agent:claude` or `system`. */
  actor: string;
  cache?: BoardCache;
  local?: LocalStore;
  repo?: RepoReader;
  machine?: Machine;
  /** The run Clara started that the caller works in, if any. */
  run?: string;
  /** How an operation that waits on something waits. Tests pass one that moves a fake clock. */
  sleep?(ms: number): Promise<void>;
  resolveReportingTeam?(actor: string, date: string): string | null;
  ownsReportingActor?(actor: string): boolean;
  correctReportingTime?: boolean;
  /** Authoritative project roster in hosted organization mode; does not rewrite config. */
  organizationPeople?: readonly string[];
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Where = 'live' | 'archive';

interface Placed {
  where: Where;
  ticket: Ticket;
}

/** A file the transaction writes or removes, with the tag it expects the file to have now. */
export interface PlannedFile {
  path: string;
  /** The tag the file has on the board that was read, or `null` when it did not exist. */
  expected: string | null;
  /** The new text, or `null` when the file is removed. */
  after: string | null;
}

export interface Plan {
  changes: Change[];
  /** Every file written or removed, the log excepted. */
  files: PlannedFile[];
}

type Hook = () => Promise<void>;

/** The ticket a file holds, when it reads as the ticket its name says. */
function readsAs(content: string, id: string): Ticket | undefined {
  try {
    const ticket = parseTicket(content);
    return ticket.id === id ? ticket : undefined;
  } catch (error) {
    if (!isClaraError(error)) throw error;
    return undefined;
  }
}

export class Transaction {
  readonly board: Board;
  readonly storage: Storage;
  readonly env: Env;
  readonly actor: string;
  readonly actorKind: ActorKind;
  readonly local: LocalStore | undefined;
  /** The git checkout the board lives in, where there is one. */
  readonly repo: RepoReader | undefined;
  /** The machine the caller runs on, where it is known. */
  readonly machine: Machine | undefined;
  /** The run Clara started that the caller works in, if any. */
  readonly run: string | undefined;
  readonly sleep: (ms: number) => Promise<void>;
  readonly resolveReportingTeam: TransactionContext['resolveReportingTeam'];
  readonly ownsReportingActor: TransactionContext['ownsReportingActor'];
  readonly correctReportingTime: boolean;
  private readonly organizationPeople: readonly string[] | undefined;
  /** The moment of the transaction, as a `Date`, an ISO timestamp and a `YYYY-MM-DD` date. */
  readonly now: Date;
  readonly ts: string;
  readonly today: string;
  /** Events emitted so far, in order. */
  readonly events: Event[] = [];
  /** Things the caller should know that did not stop the operation. */
  readonly warnings: string[] = [];

  private readonly cache: BoardCache | undefined;
  private readonly tickets = new Map<string, Placed>();
  /** Tickets written over a file the board could not read, such as one with conflict markers. */
  private readonly recovered = new Set<string>();
  private readonly sprintChanges = new Map<string, Sprint>();
  private readonly releaseChanges = new Map<string, Release>();
  private readonly agentChanges = new Map<string, AgentProfile>();
  private readonly viewChanges = new Map<string, View | null>();
  private configChange: Config | undefined;
  private readonly raw = new Map<string, PlannedFile>();
  /** New binary files, such as attachments, by path. They are only ever created, never changed. */
  private readonly binary = new Map<string, Uint8Array>();
  /**
   * The board's tickets with the ticket files written raw applied, as an undo puts them
   * back, so that what runs after (derived changes, the plan) sees the board as it will be.
   */
  private baseLive: Map<string, Ticket> | undefined;
  private baseArchived: Map<string, Ticket> | undefined;
  private readonly rawTickets = new Set<string>();
  private readonly hooks: Hook[] = [];
  private live: Map<string, Ticket> | undefined;
  private history: Promise<LoadedLog> | undefined;
  /** The newest event in the log this transaction read: its own events sort after it. */
  private newestRead: string | undefined;

  constructor(context: TransactionContext) {
    this.board = context.board;
    this.storage = context.storage;
    this.env = context.env;
    this.actor = context.actor;
    this.actorKind = parseActor(context.actor).kind;
    this.cache = context.cache;
    this.local = context.local;
    this.repo = context.repo;
    this.machine = context.machine;
    this.run = context.run;
    this.sleep = context.sleep ?? wait;
    this.resolveReportingTeam = context.resolveReportingTeam;
    this.ownsReportingActor = context.ownsReportingActor;
    this.correctReportingTime = context.correctReportingTime ?? false;
    this.organizationPeople = context.organizationPeople;
    this.now = context.env.clock.now();
    this.ts = isoSeconds(this.now);
    this.today = isoDate(this.now);
  }

  get isPerson(): boolean {
    return this.actorKind === 'person';
  }

  get isAgent(): boolean {
    return this.actorKind === 'agent';
  }

  /**
   * Refuses an agent working in a run Clara started: what a run may do is decided outside it,
   * so it does not widen its own reach (D-157).
   */
  refuseInRun(what: string): void {
    if (!this.isAgent || this.run === undefined) return;
    throw fail(
      'PERSON_ONLY',
      `${this.actor} is working in a run Clara started (${this.run}), so it does not ${what}.`,
      'Finish the ticket, or block it with a question for the person.',
      { actor: this.actor, run: this.run },
    );
  }

  /** Active people in this project; membership is not persisted inside the native board. */
  get eligiblePeople(): readonly string[] {
    return this.organizationPeople ?? this.config.people;
  }
  /** Only hosted organization callers supply an authoritative roster policy. */
  get organizationScoped(): boolean {
    return this.organizationPeople !== undefined;
  }

  /** The config, with any change this transaction made. */
  get config(): Config {
    return this.configChange ?? this.board.config;
  }

  // ---------------------------------------------------------------------------------------
  // Tickets
  // ---------------------------------------------------------------------------------------

  /** `12`, `gen-12` or `GEN-12` to `GEN-12`. */
  ticketId(input: string): string {
    return normalizeTicketId(input, this.config.key);
  }

  private placed(id: string): Placed | undefined {
    const changed = this.tickets.get(id);
    if (changed) return changed;
    const live = (this.baseLive ?? this.board.tickets).get(id);
    if (live) return { where: 'live', ticket: live };
    const archived = (this.baseArchived ?? this.board.archived).get(id);
    return archived ? { where: 'archive', ticket: archived } : undefined;
  }

  /** A ticket by id, live or archived, as this transaction sees it. */
  findTicket(id: string): Ticket | undefined {
    return this.placed(id)?.ticket;
  }

  isArchived(id: string): boolean {
    return this.placed(id)?.where === 'archive';
  }

  /**
   * A live ticket by any accepted form of its id. An archived ticket is refused with the
   * way to bring it back, and a missing one with the nearest id, when there is one.
   */
  ticket(input: string): Ticket {
    const id = this.ticketId(input);
    const placed = this.placed(id);
    if (placed?.where === 'live') return placed.ticket;
    if (placed) {
      throw fail(
        'NOT_FOUND',
        `${id} is archived.`,
        `Bring it back with \`clara restore ${id}\` first.`,
        { ticket: id, archived: true },
      );
    }
    this.assertReadable(id);
    const near = closest(id, this.liveTickets().keys());
    throw fail(
      'NOT_FOUND',
      `There is no ticket ${id}.`,
      near
        ? `Did you mean ${near}? \`clara list\` shows every ticket.`
        : '`clara list` shows every ticket.',
      { ticket: id },
    );
  }

  /**
   * A ticket by any accepted form of its id, live or archived. A missing one is refused with
   * the nearest id of either kind, when there is one (D4).
   */
  anyTicket(input: string): Ticket {
    const id = this.ticketId(input);
    const ticket = this.findTicket(id);
    if (ticket) return ticket;
    this.assertReadable(id);
    const near = closest(id, [...this.liveTickets().keys(), ...this.archivedTickets().keys()]);
    throw fail(
      'NOT_FOUND',
      `There is no ticket ${id}.`,
      near
        ? `Did you mean ${near}? \`clara list --archived\` shows every ticket, archived ones too.`
        : '`clara list --archived` shows every ticket, archived ones too.',
      { ticket: id },
    );
  }

  /**
   * A file that is there but cannot be read is not a missing ticket (M1 review): an agent told
   * "there is no ticket" would give up on work that only needs a repair, and a person would be
   * pointed at another ticket.
   */
  private assertReadable(id: string): void {
    const unreadable = this.board.problems.find(
      (problem) => problem.path === ticketPath(id) || problem.path === archivePath(id),
    );
    if (unreadable === undefined) return;
    throw fail(
      'PARSE_ERROR',
      `${id} cannot be read. ${unreadable.message}`,
      `${unreadable.hint} \`clara doctor\` lists every file it cannot read.`,
      { ticket: id, path: unreadable.path },
    );
  }

  /** Every live ticket by id, with this transaction's changes. */
  liveTickets(): ReadonlyMap<string, Ticket> {
    if (this.live) return this.live;
    const live = new Map(this.baseLive ?? this.board.tickets);
    for (const [id, placed] of this.tickets) {
      if (placed.where === 'live') live.set(id, placed.ticket);
      else live.delete(id);
    }
    this.live = live;
    return live;
  }

  /** Every archived ticket by id, with this transaction's changes. */
  archivedTickets(): ReadonlyMap<string, Ticket> {
    const archived = new Map(this.baseArchived ?? this.board.archived);
    for (const [id, placed] of this.tickets) {
      if (placed.where === 'archive') archived.set(id, placed.ticket);
      else archived.delete(id);
    }
    return archived;
  }

  readonly lookup: TicketLookup = (id) => this.findTicket(id);

  /** Records a new or changed ticket. A ticket keeps its place, live or archived. */
  saveTicket(ticket: Ticket): Ticket {
    const where = this.placed(ticket.id)?.where ?? 'live';
    this.tickets.set(ticket.id, { where, ticket });
    this.live = undefined;
    return ticket;
  }

  /**
   * Writes a ticket over a file the board could not read, such as one with conflict markers
   * in it. The write is conditional on that file being unchanged since it was read.
   */
  recover(ticket: Ticket, where: Where): Ticket {
    this.tickets.set(ticket.id, { where, ticket });
    this.recovered.add(ticket.id);
    this.live = undefined;
    return ticket;
  }

  /** Moves a ticket between `tickets/` and `archive/`. */
  place(id: string, where: Where): void {
    const placed = this.placed(id);
    if (placed === undefined)
      throw fail(
        'NOT_FOUND',
        `There is no ticket ${id}.`,
        '`clara list --archived` shows every ticket, archived ones too.',
      );
    this.tickets.set(id, { where, ticket: placed.ticket });
    this.live = undefined;
  }

  /**
   * Every ticket whose file this transaction writes, through a record or raw, with where
   * it ends up. A ticket whose file goes away, or no longer reads, has no place.
   */
  touchedTickets(): Map<string, Placed | undefined> {
    const touched = new Map<string, Placed | undefined>();
    for (const id of [...this.rawTickets].sort()) touched.set(id, this.placed(id));
    for (const [id, placed] of this.tickets) touched.set(id, placed);
    return touched;
  }

  // ---------------------------------------------------------------------------------------
  // Sprints, releases, agents, views, config
  // ---------------------------------------------------------------------------------------

  sprintId(input: string): string {
    return normalizeSprintId(input);
  }

  sprints(): ReadonlyMap<string, Sprint> {
    if (this.sprintChanges.size === 0) return this.board.sprints;
    return new Map([...this.board.sprints, ...this.sprintChanges]);
  }

  sprint(input: string): Sprint {
    const id = this.sprintId(input);
    const sprint = this.sprints().get(id);
    if (sprint) return sprint;
    throw fail(
      'NOT_FOUND',
      `There is no sprint ${id}.`,
      '`clara sprint list` shows every sprint.',
      {
        sprint: id,
      },
    );
  }

  saveSprint(sprint: Sprint): Sprint {
    this.sprintChanges.set(sprint.id, sprint);
    return sprint;
  }

  releases(): ReadonlyMap<string, Release> {
    if (this.releaseChanges.size === 0) return this.board.releases;
    return new Map([...this.board.releases, ...this.releaseChanges]);
  }

  saveRelease(release: Release): Release {
    this.releaseChanges.set(release.id, release);
    return release;
  }

  agents(): ReadonlyMap<string, AgentProfile> {
    if (this.agentChanges.size === 0) return this.board.agents;
    return new Map([...this.board.agents, ...this.agentChanges]);
  }

  saveAgent(agent: AgentProfile): AgentProfile {
    this.agentChanges.set(agent.name, agent);
    return agent;
  }

  views(): ReadonlyMap<string, View> {
    if (this.viewChanges.size === 0) return this.board.views;
    const views = new Map(this.board.views);
    for (const [name, view] of this.viewChanges) {
      if (view === null) views.delete(name);
      else views.set(name, view);
    }
    return views;
  }

  /** `null` removes the view. */
  saveView(name: string, view: View | null): void {
    this.viewChanges.set(name, view);
  }

  saveConfig(config: Config): Config {
    this.configChange = config;
    return config;
  }

  /**
   * Writes or removes a file as it is, outside the records above: the files `init` lays
   * down, and the old contents an undo puts back. `expected` is the tag the file must have
   * now, or `null` when it must not exist.
   */
  writeFile(path: string, content: string | null, expected: string | null): void {
    this.raw.set(path, { path, expected, after: content });
    const live = nameIn(path, TICKETS_DIR, '.md');
    const id = live ?? nameIn(path, ARCHIVE_DIR, '.md');
    if (id === undefined) return;
    this.baseLive ??= new Map(this.board.tickets);
    this.baseArchived ??= new Map(this.board.archived);
    const place = live === undefined ? this.baseArchived : this.baseLive;
    const ticket = content === null ? undefined : readsAs(content, id);
    if (ticket === undefined) place.delete(id);
    else place.set(id, ticket);
    this.rawTickets.add(id);
    this.live = undefined;
  }

  /**
   * Creates a binary file, such as an attachment. The write is conditional on the file not
   * being there, so two writers that chose the same name cannot overwrite each other. Binary
   * files stay out of `Plan.files`: undo works on text, and an operation that writes one says
   * it cannot be undone.
   */
  writeBytes(path: string, content: Uint8Array): void {
    this.binary.set(path, content);
  }

  // ---------------------------------------------------------------------------------------
  // Events, warnings, history
  // ---------------------------------------------------------------------------------------

  /** Records one event at the transaction's moment. `actor` defaults to whoever is acting. */
  emit(
    kind: EventKind,
    options: { ticket?: string; data?: Record<string, unknown>; actor?: string } = {},
  ): Event {
    const event = makeEvent(this.env, options.actor ?? this.actor, kind, {
      ticket: options.ticket,
      data: options.data,
      ts: this.ts,
      // An operation that read the log acts on all of it, so its events come after all of it.
      after: this.newestRead,
    });
    this.events.push(event);
    return event;
  }

  warn(text: string): void {
    if (!this.warnings.includes(text)) this.warnings.push(text);
  }

  /**
   * Warns that what an operation lists or counts leaves out the tickets whose files cannot
   * be read, so whoever reads it knows it is short and how to fix that (M2 review #5).
   * `archived` counts the archive's files too, for an operation that reads them.
   */
  warnUnreadable(archived = false): void {
    const count = this.board.problems.filter(
      ({ path }) =>
        path.startsWith(`${TICKETS_DIR}/`) || (archived && path.startsWith(`${ARCHIVE_DIR}/`)),
    ).length;
    if (count === 0) return;
    this.warn(
      count === 1
        ? '1 ticket file cannot be read, so it is left out. `clara doctor` says how to fix it.'
        : `${count} ticket files cannot be read, so they are left out. \`clara doctor\` says how to fix them.`,
    );
  }

  /** The stored log, read once per transaction (and cached across them). */
  log(): Promise<LoadedLog> {
    this.history ??= loadLog(this.storage, this.cache?.log).then((loaded) => {
      this.follow(loaded.events.at(-1)?.id);
      return loaded;
    });
    return this.history;
  }

  /**
   * Makes this transaction's events sort after every event in the newest log files. Without
   * it, a teammate whose clock runs fast leaves events that sort after ours for as long as
   * their clock is ahead, and replay would undo our changes (M1 review). The engine calls it
   * before every write.
   */
  async followLog(): Promise<void> {
    this.follow(await newestLoggedId(this.storage, logPathFor(this.ts), this.cache?.log));
  }

  private follow(id: string | undefined): void {
    if (id !== undefined && (this.newestRead === undefined || id > this.newestRead)) {
      this.newestRead = id;
    }
  }

  /** The stored log followed by this transaction's events. */
  async allEvents(): Promise<Event[]> {
    return [...(await this.log()).events, ...this.events];
  }

  /**
   * The next free ticket id. Numbers are never reused (D-011): the highest number on the
   * board, in the archive, or ever handed out by a `created` event, plus one.
   */
  async nextTicketId(): Promise<string> {
    const key = this.config.key;
    let highest = highestAllocated(await this.allEvents(), key).ticket;
    for (const id of [
      ...this.board.tickets.keys(),
      ...this.board.archived.keys(),
      ...this.tickets.keys(),
    ]) {
      highest = Math.max(highest, ticketNumber(id));
    }
    // A file the board could not read still holds its number.
    for (const problem of this.board.problems) {
      const name = /^(?:tickets|archive)\/([^/]+)\.md$/.exec(problem.path)?.[1];
      const parts = name === undefined ? undefined : splitTicketId(name);
      if (parts && parts.key === key) highest = Math.max(highest, parts.number);
    }
    return ticketId(key, highest + 1);
  }

  /** The next free sprint id, by the same rule. */
  async nextSprintId(): Promise<string> {
    let highest = highestAllocated(await this.allEvents(), this.config.key).sprint;
    for (const id of this.sprints().keys()) highest = Math.max(highest, sprintNumber(id));
    // A sprint file the board could not read still holds its number, as with tickets.
    for (const problem of this.board.problems) {
      const number = /^sprints\/S([1-9][0-9]{0,5})\.md$/.exec(problem.path)?.[1];
      if (number !== undefined) highest = Math.max(highest, Number(number));
    }
    return `S${highest + 1}`;
  }

  /** Runs after a successful commit, in order. For machine-local bookkeeping only. */
  afterCommit(hook: Hook): void {
    this.hooks.push(hook);
  }

  async runHooks(): Promise<void> {
    for (const hook of this.hooks) await hook();
  }

  // ---------------------------------------------------------------------------------------
  // Turning the transaction into a commit
  // ---------------------------------------------------------------------------------------

  /** True when the transaction changed anything at all. */
  get touched(): boolean {
    return (
      this.events.length > 0 ||
      this.tickets.size > 0 ||
      this.sprintChanges.size > 0 ||
      this.releaseChanges.size > 0 ||
      this.agentChanges.size > 0 ||
      this.viewChanges.size > 0 ||
      this.configChange !== undefined ||
      this.raw.size > 0 ||
      this.binary.size > 0
    );
  }

  /**
   * The files to write. A record is written only when its text changes, except a ticket
   * with an event, which is always written so that its `updated` moves (D-009). Every write
   * is conditional on the tag the board was read with.
   */
  plan(): Plan {
    const files: PlannedFile[] = [];
    const tag = (path: string): string | null => this.board.tags.get(path) ?? null;
    const taken = new Map<string, string>();
    for (const path of this.board.tags.keys()) taken.set(path.toLowerCase(), path);
    /**
     * A new file must not land on one that is there already. Without this, a file the board
     * could not read made every create fail with CONFLICT and "run it again", which never
     * helps (M1 review). Names that differ only in case are one file on macOS and Windows.
     */
    const mustBeNew = (path: string): void => {
      const other = taken.get(path.toLowerCase());
      if (other === undefined) return;
      if (other === path) {
        const problem = this.board.problems.find((candidate) => candidate.path === path);
        throw fail(
          'PARSE_ERROR',
          `${path} is already there but cannot be read, so Clara will not write over it.`,
          `${problem ? `${problem.message} ` : ''}Fix or remove that file. \`clara doctor\` lists every file it cannot read.`,
          { path },
        );
      }
      throw fail(
        'ALREADY_EXISTS',
        `${path} would clash with ${other}: the names differ only in case, and on macOS and Windows they are one file.`,
        'Choose a name that differs in more than case.',
        { path, existing: other },
      );
    };
    const record = (path: string, before: string | undefined, after: string | null) => {
      if (after === (before ?? null)) return;
      if (before === undefined) mustBeNew(path);
      files.push({ path, expected: before === undefined ? null : tag(path), after });
    };

    const withEvents = new Set<string>();
    for (const event of this.events) if (event.ticket !== undefined) withEvents.add(event.ticket);
    const ids = new Set([...this.tickets.keys(), ...withEvents]);
    for (const id of [...ids].sort()) {
      const original = this.board.tickets.has(id)
        ? { where: 'live' as Where, ticket: this.board.tickets.get(id) as Ticket }
        : this.board.archived.has(id)
          ? { where: 'archive' as Where, ticket: this.board.archived.get(id) as Ticket }
          : undefined;
      // A file written raw and never recorded is written as it is, below.
      if (!this.tickets.has(id) && this.rawTickets.has(id)) continue;
      const next = this.tickets.get(id) ?? original;
      if (next === undefined) continue;
      const path = next.where === 'live' ? ticketPath(id) : archivePath(id);
      if (original === undefined) {
        if (!this.recovered.has(id)) mustBeNew(path);
        files.push({
          path,
          expected: this.recovered.has(id) ? tag(path) : null,
          after: serializeTicket({ ...next.ticket, updated: this.ts }),
        });
        continue;
      }
      const oldPath = original.where === 'live' ? ticketPath(id) : archivePath(id);
      const same =
        serializeTicket({ ...next.ticket, updated: original.ticket.updated }) ===
        serializeTicket(original.ticket);
      if (same && oldPath === path && !withEvents.has(id)) continue;
      const after = serializeTicket({ ...next.ticket, updated: this.ts });
      if (oldPath === path) {
        files.push({ path, expected: tag(path), after });
      } else {
        files.push({ path: oldPath, expected: tag(oldPath), after: null });
        files.push({ path, expected: null, after });
      }
    }

    for (const [id, sprint] of this.sprintChanges) {
      const before = this.board.sprints.get(id);
      record(sprintPath(id), before && serializeSprint(before), serializeSprint(sprint));
    }
    for (const [id, release] of this.releaseChanges) {
      const before = this.board.releases.get(id);
      record(releasePath(id), before && serializeRelease(before), serializeRelease(release));
    }
    for (const [name, agent] of this.agentChanges) {
      const before = this.board.agents.get(name);
      record(agentPath(name), before && serializeAgent(before), serializeAgent(agent));
    }
    for (const [name, view] of this.viewChanges) {
      const before = this.board.views.get(name);
      record(viewPath(name), before && serializeView(before), view && serializeView(view));
    }
    if (this.configChange !== undefined) {
      record(CONFIG_PATH, serializeConfig(this.board.config), serializeConfig(this.configChange));
    }
    for (const file of this.raw.values()) {
      // A ticket recorded after its file was written raw is written from the record.
      const id = nameIn(file.path, TICKETS_DIR, '.md') ?? nameIn(file.path, ARCHIVE_DIR, '.md');
      if (id !== undefined && this.tickets.has(id)) continue;
      files.push(file);
    }

    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const logPath = logPathFor(this.ts);
    const logText = `${this.events.map(serializeEvent).join('\n')}\n`;
    // A repair that rewrites this month's log carries the new events in the same write.
    const rewrite =
      this.events.length > 0
        ? files.find((file) => file.path === logPath && file.after !== null)
        : undefined;
    if (rewrite !== undefined) {
      const text = rewrite.after as string;
      rewrite.after = text === '' || text.endsWith('\n') ? text + logText : `${text}\n${logText}`;
    }
    const changes: Change[] = files.map((file) =>
      file.after === null
        ? file.expected === null
          ? { type: 'delete', path: file.path }
          : { type: 'delete', path: file.path, ifTag: file.expected }
        : { type: 'write', path: file.path, content: file.after, ifTag: file.expected },
    );
    for (const [path, content] of [...this.binary].sort(([a], [b]) => (a < b ? -1 : 1))) {
      changes.push({ type: 'write', path, content, ifTag: null });
    }
    if (this.events.length > 0 && rewrite === undefined) {
      changes.push({ type: 'append', path: logPath, content: logText });
    }
    return { changes, files };
  }
}
