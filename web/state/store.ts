/**
 * The board as the page holds it, and every change the page makes to it.
 *
 * The board arrives whole when the page connects, then as patches applied with the same code
 * that made them (`library/model/patch.ts`). A patch that does not follow from the version
 * held means one was missed, and the page reconnects for a whole board.
 *
 * A change shows at once (docs/DESIGN.md, "Nothing waits"): `act` lays an override over the
 * cards it touches, keeps it until the board the server sends has caught up, and takes it
 * away with a toast saying why when the board says no. Nothing here is a singleton, so two
 * boards can live on one page (C4.9).
 */
import { batch, computed, type ReadonlySignal, type Signal, signal } from '@preact/signals';
import { applyPatch, compareCards } from '../../library/model/patch.js';
import {
  type Account,
  type Answer,
  type BoardProblem,
  type BoardValue,
  CallError,
  type Card,
  type Chats,
  type ClaraClient,
  type Config,
  type Connection,
  type Event,
  type Following,
  type Home,
  type KnownPullRequest,
  type ProjectCard,
  type Runs,
} from '../client/types.js';
import { eventSentence } from '../lib/events.js';
import { countNeeds, type Inbox, type Needs, needsOf } from '../lib/needs.js';
import { canReadManagerBoard, organizationProject } from './organization.js';

/** A button on a toast, such as Undo. */
export interface ToastAction {
  label: string;
  run(): void;
}

export interface Toast {
  id: number;
  tone: 'info' | 'error';
  message: string;
  hint?: string;
  action?: ToastAction;
}

/** One operation to call, as part of a change made in several. */
export interface Step {
  name: string;
  input: Record<string, unknown>;
}

/** A change to one card, shown before the board has it. */
export interface CardChange {
  id: string;
  change: Partial<Card>;
}

export interface ActOptions {
  /** Shown at once, kept until the board catches up, and taken back on a refusal. */
  optimistic?: CardChange[];
  /** Said in a toast when it worked. */
  done?: string;
  /** Offers to undo it from that toast. */
  undo?: boolean;
  /** Leaves a refusal to the caller instead of a toast. */
  quiet?: boolean;
}

export interface StoreOptions {
  now?: () => number;
  setTimeout?: (run: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  /** How long to allow normal stream delivery before requesting a fresh authorized board. */
  settleMs?: number;
  /** The least time between two announcements in the live region. */
  announceMs?: number;
  /** How long the board stays still before what needs you is asked again. */
  inboxMs?: number;
  /** How often the runs are asked again while one is going. */
  runsMs?: number;
  /** How often the chats are asked again while one is open. */
  chatsMs?: number;
  /**
   * A board that cannot be changed from this page, as the static board `clara export --static`
   * writes (D-132): nothing is asked of a person here, and every change is refused.
   */
  readOnly?: ReadOnlyBoard;
}

/** A board shown as it stood at one moment, and changed only in its repository. */
export interface ReadOnlyBoard {
  /** When it was taken, as an ISO timestamp. */
  at: string;
  /** The commit it was taken at, when it was taken in a git repository. */
  commit?: string;
}

/** What a change on a read-only board is answered with. */
export const READ_ONLY_REFUSAL = {
  code: 'READ_ONLY',
  message: 'This board is a snapshot, so nothing on it can be changed here.',
  hint: 'Change the board with clara in its repository; the next export shows it.',
} as const;

/** What the live region says about other people's and agents' changes. */
const ANNOUNCED = new Set([
  'moved',
  'claimed',
  'blocked',
  'answered',
  'completed',
  'approved',
  'rejected',
  'changes_requested',
  'created',
  'commented',
]);

const RECENT_EVENTS = 300;
/** How many runs the page holds, newest first; the runs view says how many there are in all. */
export const RUNS_LISTED = 50;

/**
 * Two lists of events as one, newest first by id, each once, and no more than the page keeps.
 * An event pulled from another machine can be older than ones already shown, so it goes in
 * its place rather than at the top.
 */
export function newestFirst(added: readonly Event[], kept: readonly Event[]): Event[] {
  const byId = new Map<string, Event>();
  for (const event of [...kept, ...added]) byId.set(event.id, event);
  return [...byId.values()]
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, RECENT_EVENTS);
}
const RECENT_VERSIONS = 64;

export function isRefusal(value: unknown): value is CallError {
  return value instanceof CallError;
}

function asRefusal(error: unknown): CallError {
  if (error instanceof CallError) return error;
  return new CallError(
    'INTERNAL',
    'Something went wrong in the page.',
    'Reload the page. If it keeps happening, please report it.',
    0,
  );
}

export function createStore(client: ClaraClient, options: StoreOptions = {}) {
  const now = options.now ?? Date.now;
  const later = options.setTimeout ?? ((run, ms) => globalThis.setTimeout(run, ms));
  const cancel =
    options.clearTimeout ??
    ((handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  const settleMs = options.settleMs ?? 3000;
  const announceMs = options.announceMs ?? 2000;
  const inboxMs = options.inboxMs ?? 300;
  const runsMs = options.runsMs ?? 2000;
  const chatsMs = options.chatsMs ?? 5000;
  const readOnly = options.readOnly;

  const board: Signal<BoardValue | undefined> = signal(undefined);
  const connection: Signal<Connection> = signal('connecting');
  const problem: Signal<BoardProblem | undefined> = signal(undefined);
  const me: Signal<string | undefined> = signal(undefined);
  const serverVersion: Signal<string | undefined> = signal(undefined);
  /** What the server says about a simulated board, as `clara demo`'s; undefined for a real one. */
  const simulation: Signal<string | undefined> = signal(undefined);
  /** On the hosted board, who is signed in: what the page offers, to sign in or out (D-138). */
  const account: Signal<Account | undefined> = signal(undefined);
  /** The workspace the board is a project of, when it is one (D13, 2). */
  const workspace: Signal<string | undefined> = signal(undefined);
  /** The board's folder on this machine, when `clara serve` says it. */
  const folder: Signal<string | undefined> = signal(undefined);
  /** Whether the server lists every Clara project on this machine (D-166). */
  const machine: Signal<boolean> = signal(false);
  const events: Signal<readonly Event[]> = signal([]);
  const toasts: Signal<readonly Toast[]> = signal([]);
  const announcement: Signal<string> = signal('');
  const inbox: Signal<Inbox | undefined> = signal(undefined);
  /**
   * The runs on the machine serving the page (D8), with the day's spend and the permissions
   * agents wait on; a refusal where the board keeps no runs, as in the hosted app.
   */
  const runs: Signal<Runs | CallError | undefined> = signal(undefined);
  /**
   * What gh last said about each ticket's pull request, by ticket id (D-162). Empty where the
   * board keeps no local folder, as in the hosted app, or no ticket names one.
   */
  const prs: Signal<ReadonlyMap<string, KnownPullRequest>> = signal(new Map());
  /**
   * The Claude Code chats on the machine serving the page, the open ones first (D-158); none
   * where the board keeps no local folder.
   */
  const chats: Signal<Chats | undefined> = signal(undefined);
  /** The open chat on each ticket, by ticket id. */
  const chatOn: ReadonlySignal<ReadonlyMap<string, Chats['chats'][number]>> = computed(() => {
    const open = new Map<string, Chats['chats'][number]>();
    for (const chat of chats.value?.chats ?? []) {
      if (chat.live && chat.ticket !== undefined && !open.has(chat.ticket)) {
        open.set(chat.ticket, chat);
      }
    }
    return open;
  });
  /** The time, a little behind, so relative times like "4 min ago" stay true. */
  const clock: Signal<number> = signal(now());
  // Each unresolved action owns only its own fields. A later refusal can't undo an earlier save.
  type Layer = ReadonlyMap<string, Partial<Card>>;
  const overrides = signal<ReadonlyMap<number, Layer>>(new Map());
  const cards: ReadonlySignal<readonly Card[]> = computed(() => {
    const tickets = board.value?.tickets ?? [];
    if (!overrides.value.size) return tickets;
    const edits = new Map<string, Partial<Card>>();
    for (const layer of overrides.value.values()) {
      for (const [id, change] of layer) edits.set(id, { ...edits.get(id), ...change });
    }
    return tickets
      .map((card) => (edits.has(card.id) ? { ...card, ...edits.get(card.id) } : card))
      .sort(compareCards);
  });

  const byId: ReadonlySignal<ReadonlyMap<string, Card>> = computed(
    () => new Map(cards.value.map((card) => [card.id, card])),
  );

  /** The newest thing an agent did on each ticket, for the live line on its card. */
  const agentLines: ReadonlySignal<ReadonlyMap<string, Event>> = computed(() => {
    const lines = new Map<string, Event>();
    for (const event of events.value) {
      if (event.ticket === undefined || !event.actor.startsWith('agent:')) continue;
      if (!lines.has(event.ticket)) lines.set(event.ticket, event);
    }
    return lines;
  });

  // --- toasts ------------------------------------------------------------------------------

  let nextToast = 1;
  function notify(toast: Omit<Toast, 'id'>): number {
    const id = nextToast++;
    toasts.value = [...toasts.value.slice(-4), { ...toast, id }];
    return id;
  }
  function dismiss(id: number): void {
    toasts.value = toasts.value.filter((toast) => toast.id !== id);
  }

  // --- the live region ----------------------------------------------------------------------

  let queue: { text: string; move: boolean }[] = [];
  let lastSaid = Number.NEGATIVE_INFINITY;
  let sayTimer: unknown;
  function flush(): void {
    sayTimer = undefined;
    if (queue.length === 0) return;
    const moves = queue.filter((item) => item.move).length;
    announcement.value =
      queue.length === 1
        ? (queue[0]?.text ?? '')
        : moves === queue.length
          ? `${queue.length} tickets moved`
          : `${queue.length} changes on the board`;
    queue = [];
    lastSaid = now();
  }
  function say(text: string, move = false): void {
    queue.push({ text, move });
    if (sayTimer !== undefined) return;
    sayTimer = later(flush, Math.max(0, lastSaid + announceMs - now()));
  }

  // --- optimistic changes -------------------------------------------------------------------

  let nextToken = 1;
  const waiting = new Map<number, string>();
  let refreshTimer: unknown;
  // A post-ack stream can settle only writes already acknowledged when it was opened.
  let refreshing: number[] | undefined;
  let scopeEpoch = 0;
  const recentVersions: string[] = [];
  /**
   * The settings a `config.set` answered with, kept like a card's change until the board shows
   * them. A setting such as the setup commands is a list saved whole, so a second change made
   * before the board caught up would otherwise be made to the old list and drop the first.
   */
  const savedConfig: Signal<{ config: Config; token: number } | undefined> = signal(undefined);

  function lay(changes: readonly CardChange[], token: number): void {
    const layer = new Map<string, Partial<Card>>();
    for (const { id, change } of changes) layer.set(id, { ...layer.get(id), ...change });
    overrides.value = new Map(overrides.value).set(token, layer);
  }
  function cancelIdleRefresh(): void {
    if (!waiting.size && refreshTimer !== undefined) {
      cancel(refreshTimer);
      refreshTimer = undefined;
    }
  }
  function lift(token: number, confirmed = false): void {
    waiting.delete(token);
    cancelIdleRefresh();
    if (savedConfig.value?.token === token) savedConfig.value = undefined;
    const done = overrides.value.get(token);
    if (done === undefined) return;
    const next = new Map(overrides.value);
    next.delete(token);
    // A newer reflected change must not reveal an older unconfirmed value for the same field.
    // An older action that actually commits later will be shown by the authoritative stream.
    if (confirmed) {
      for (const [older, prior] of next) {
        if (older >= token) continue;
        const remaining = new Map(prior);
        for (const [id, applied] of done) {
          const pending = prior.get(id);
          if (!pending) continue;
          const fields = Object.fromEntries(
            Object.entries(pending).filter(([key]) => !Object.hasOwn(applied, key)),
          );
          if (Object.keys(fields).length) remaining.set(id, fields);
          else remaining.delete(id);
        }
        if (remaining.size) next.set(older, remaining);
        else {
          next.delete(older);
          if (savedConfig.value?.token !== older) waiting.delete(older);
        }
      }
    }
    overrides.value = next;
    cancelIdleRefresh();
  }
  function settleWaiting(): void {
    const version = board.value?.version;
    if (version === undefined) return;
    for (const [token, expected] of waiting) if (version === expected) lift(token, true);
  }
  function scheduleRefresh(): void {
    if (refreshTimer !== undefined || refreshing !== undefined || !waiting.size) return;
    refreshTimer = later(() => {
      refreshTimer = undefined;
      if (!following || !waiting.size || connection.value === 'locked') return;
      refreshing = [...waiting.keys()];
      following.reconnect();
    }, settleMs);
  }
  function clearPending(): void {
    scopeEpoch++;
    if (refreshTimer !== undefined) cancel(refreshTimer);
    refreshTimer = undefined;
    refreshing = undefined;
    waiting.clear();
    overrides.value = new Map();
    savedConfig.value = undefined;
    recentVersions.length = 0;
  }
  function remember(version: string): void {
    recentVersions.push(version);
    if (recentVersions.length > RECENT_VERSIONS) recentVersions.shift();
  }

  // --- what needs you -----------------------------------------------------------------------

  let inboxTimer: unknown;
  let inboxAsked = 0;
  function askInbox(): void {
    if (!canReadManagerBoard()) return;
    if (inboxTimer !== undefined) cancel(inboxTimer);
    inboxTimer = later(() => {
      inboxTimer = undefined;
      const asked = ++inboxAsked;
      client.call<Inbox>('activity.inbox', {}).then(
        (answer) => {
          // A slower answer to an older question never replaces a newer one.
          if (asked === inboxAsked) inbox.value = answer.value;
        },
        () => {
          // Kept as it was: the counter is a convenience, and the board shows the same facts.
        },
      );
    }, inboxMs);
  }

  // --- the runs here -------------------------------------------------------------------------

  let runsTimer: unknown;
  let runsAsked = 0;
  /** False once the server says this board keeps no runs: it never will, so it is not asked. */
  let keepsRuns = true;
  /**
   * Asks for the runs `ms` from now. A run's start and end are events on the board, so a
   * change to the board asks again; while a run is going, what it spends and asks changes
   * without the board changing, so it is asked every `runsMs` until none is.
   */
  function askRuns(ms = inboxMs): void {
    if (organizationProject() && !organizationProject()?.canManage) return;
    if (!keepsRuns) return;
    if (runsTimer !== undefined) cancel(runsTimer);
    runsTimer = later(() => {
      runsTimer = undefined;
      const asked = ++runsAsked;
      client.call<Runs>('run.list', { limit: RUNS_LISTED }).then(
        (answer) => {
          if (asked !== runsAsked) return;
          runs.value = answer.value;
          if (answer.value.going > 0 && following !== undefined) askRuns(runsMs);
        },
        (error: unknown) => {
          if (asked !== runsAsked) return;
          const refusal = asRefusal(error);
          if (refusal.code === 'NO_RUN') keepsRuns = false;
          // A list already shown stays: the next change to the board asks again.
          if (!keepsRuns || runs.value === undefined || isRefusal(runs.value)) {
            runs.value = refusal;
          }
        },
      );
    }, ms);
  }

  // --- the chats -----------------------------------------------------------------------------

  let chatsTimer: unknown;
  let chatsAsked = 0;
  /**
   * Asks for the chats `ms` from now. A chat starting or ending is an event on the board; what
   * an open chat is doing is not, so the chats are asked every `chatsMs` while one is open.
   */
  function askChats(ms = inboxMs): void {
    if (organizationProject() && !organizationProject()?.canManage) return;
    if (chatsTimer !== undefined) cancel(chatsTimer);
    chatsTimer = later(() => {
      chatsTimer = undefined;
      const asked = ++chatsAsked;
      client.call<Chats>('session.list', { limit: 100 }).then(
        (answer) => {
          if (asked !== chatsAsked) return;
          chats.value = answer.value;
          if (answer.value.live > 0 && following !== undefined) askChats(chatsMs);
        },
        () => {
          // Kept as it was: the next change to the board asks again.
        },
      );
    }, ms);
  }

  // --- the pull requests ---------------------------------------------------------------------

  let prsTimer: unknown;
  let prsAsked = 0;
  /**
   * Asks what gh last said about the tickets' pull requests. `clara serve` asks gh about once a
   * minute without the board changing, so the page asks on each change and with the clock.
   */
  function askPrs(): void {
    if (prsTimer !== undefined) cancel(prsTimer);
    prsTimer = later(() => {
      prsTimer = undefined;
      const asked = ++prsAsked;
      client.call<{ prs: KnownPullRequest[] }>('pr.list', {}).then(
        (answer) => {
          if (asked !== prsAsked) return;
          prs.value = new Map(answer.value.prs.map((pr) => [pr.ticket, pr]));
        },
        () => {
          // Kept as it was: the ticket still names its pull request.
        },
      );
    }, inboxMs);
  }

  /** What waits on the person at this page, as the board now stands (lib/needs.ts). */
  const needs: ReadonlySignal<Needs> = computed(() => {
    const here = runs.value;
    const waiting = here === undefined || isRefusal(here) ? [] : here.waiting;
    return needsOf(inbox.value, byId.value, events.value, me.value, waiting);
  });
  /** How many tickets wait on the person, for the header's counter. */
  const needsCount: ReadonlySignal<number> = computed(() => countNeeds(needs.value));

  // --- following the board ------------------------------------------------------------------

  let following: Following | undefined;
  let ticking: ReturnType<typeof setInterval> | undefined;

  function take(next: BoardValue, full = false): void {
    batch(() => {
      board.value = next;
      problem.value = undefined;
      if (full) recentVersions.length = 0;
      remember(next.version);
      settleWaiting();
    });
    // A read-only board asks nothing of whoever reads it, and keeps no runs.
    if (readOnly !== undefined) return;
    askInbox();
    askRuns();
    askPrs();
    askChats();
  }

  function onPatch(patch: Parameters<typeof applyPatch>[1]): void {
    const current = board.value;
    const next = current === undefined ? undefined : applyPatch(current, patch);
    if (next === undefined) {
      following?.reconnect();
      return;
    }
    batch(() => {
      take(next);
      if (patch.events.length > 0) events.value = newestFirst(patch.events, events.value);
    });
    for (const event of patch.events) {
      if (event.actor === me.value || !ANNOUNCED.has(event.kind)) continue;
      say(eventSentence(event), event.kind === 'moved');
    }
  }

  async function seedEvents(): Promise<void> {
    try {
      const answer = await client.call<{ events: Event[] }>('activity.list', { limit: 100 });
      events.value = newestFirst(answer.value.events, events.value);
    } catch {
      // The feed fills from the live stream instead.
    }
  }

  function start(): void {
    if (following !== undefined) return;
    let ticks = 0;
    ticking = setInterval(() => {
      clock.value = now();
      if (readOnly !== undefined) return;
      // A chat that started or ended where the board did not hear, and gh's latest answer.
      askChats(0);
      if (++ticks % 2 === 0) askPrs();
    }, 30_000);
    let seeded = false;
    const epoch = scopeEpoch;
    following = client.follow({
      board(next) {
        if (epoch !== scopeEpoch) return;
        batch(() => {
          take(next, true);
          if (refreshing !== undefined) {
            for (const token of refreshing) lift(token, true);
            refreshing = undefined;
            scheduleRefresh();
          }
        });
        if (!seeded) {
          seeded = true;
          void seedEvents();
        }
      },
      patch(patch) {
        if (epoch === scopeEpoch) onPatch(patch);
      },
      problem(found) {
        if (epoch !== scopeEpoch) return;
        problem.value = found;
      },
      connection(state) {
        if (epoch !== scopeEpoch) return;
        if (state === 'locked') clearPending();
        connection.value = state;
      },
    });
    client.session().then(
      (session) => {
        if (epoch !== scopeEpoch) return;
        // Whoever reads a read-only board is nobody on it.
        if (readOnly === undefined) me.value = session.actor;
        serverVersion.value = session.version;
        simulation.value = session.simulation;
        account.value = session.account;
        workspace.value = session.workspace;
        folder.value = session.folder;
        machine.value = session.projects === true && client.projects !== undefined;
      },
      (error: unknown) => {
        if (epoch !== scopeEpoch) return;
        const refusal = asRefusal(error);
        // The hosted board, for someone who has not signed in: the page offers to.
        if (refusal.code === 'NOT_SIGNED_IN') account.value = { signedIn: false };
        if (refusal.status === 401 || refusal.status === 403) {
          clearPending();
          connection.value = 'locked';
        }
      },
    );
  }

  function stop(): void {
    following?.close();
    following = undefined;
    if (ticking !== undefined) clearInterval(ticking);
    ticking = undefined;
    if (sayTimer !== undefined) cancel(sayTimer);
    if (inboxTimer !== undefined) cancel(inboxTimer);
    if (runsTimer !== undefined) cancel(runsTimer);
    runsTimer = undefined;
    if (prsTimer !== undefined) cancel(prsTimer);
    prsTimer = undefined;
    if (chatsTimer !== undefined) cancel(chatsTimer);
    chatsTimer = undefined;
    clearPending();
  }

  // --- calls --------------------------------------------------------------------------------

  /** Reads without changing anything: a refusal is returned for the view to show. */
  async function read<T>(
    name: string,
    input: Record<string, unknown> = {},
  ): Promise<T | CallError> {
    try {
      return (await client.call<T>(name, input)).value;
    } catch (error) {
      return asRefusal(error);
    }
  }

  /** Changes the board. A refusal shows as a toast with Clara's hint, unless `quiet`. */
  async function act<T>(
    name: string,
    input: Record<string, unknown> = {},
    opts: ActOptions = {},
  ): Promise<Answer<T> | CallError> {
    const result = await actAll([{ name, input }], opts);
    return isRefusal(result) ? result : (result[0] as Answer<T>);
  }

  /**
   * Several changes made as one, such as a card dropped into another lane, column and place:
   * shown at once, sent in order, and stopped at the first refusal, which takes the picture
   * back to what the board says (the steps before it stay done, and the board shows them).
   * The toast's undo takes back every step that changed something, by name, newest first, so
   * a change made since is never the one taken back; after a refusal, it is offered for the
   * steps that were done.
   */
  async function actAll(
    steps: readonly Step[],
    opts: ActOptions = {},
  ): Promise<Answer<unknown>[] | CallError> {
    if (readOnly !== undefined) {
      const { code, message, hint } = READ_ONLY_REFUSAL;
      const refusal = new CallError(code, message, hint, 0);
      if (opts.quiet !== true) notify({ tone: 'error', message, hint });
      return refusal;
    }
    const epoch = scopeEpoch;
    const token = nextToken++;
    if (opts.optimistic !== undefined && opts.optimistic.length > 0) lay(opts.optimistic, token);
    const answers: Answer<unknown>[] = [];
    for (const step of steps) {
      try {
        answers.push(await client.call(step.name, step.input));
        if (epoch !== scopeEpoch)
          return new CallError(
            'SCOPE_CHANGED',
            'The board connection changed.',
            'Reopen the board to check what was saved.',
            0,
          );
      } catch (error) {
        if (epoch !== scopeEpoch) return asRefusal(error);
        lift(token);
        const refusal = asRefusal(error);
        if (refusal.code === 'NO_KEY' || refusal.code === 'WRONG_KEY') {
          clearPending();
          connection.value = 'locked';
        }
        if (opts.quiet !== true) {
          notify({ tone: 'error', message: refusal.message, hint: refusal.hint });
          const undo = opts.undo === true ? undoOf(answers) : undefined;
          if (undo !== undefined) {
            notify({ tone: 'info', message: 'What was done before that is kept.', action: undo });
          }
        }
        return refusal;
      }
    }
    const changed = answers.filter((answer) => answer.changed);
    const settings = steps.findLastIndex(
      (step, at) => step.name === 'config.set' && answers[at]?.changed,
    );
    if (settings !== -1) {
      const value = answers[settings]?.value as { config?: Config } | undefined;
      if (value?.config !== undefined) savedConfig.value = { config: value.config, token };
    }
    const latest = changed.at(-1);
    if (latest === undefined) lift(token);
    else if (recentVersions.includes(latest.version)) lift(token, true);
    else if (savedConfig.value?.token === token || overrides.value.has(token)) {
      waiting.set(token, latest.version);
      scheduleRefresh();
    }
    for (const answer of answers) {
      for (const warning of answer.warnings) notify({ tone: 'info', message: warning });
    }
    if (opts.done !== undefined && changed.length > 0) {
      const undo = opts.undo === true ? undoOf(answers) : undefined;
      notify({ tone: 'info', message: opts.done, ...(undo === undefined ? {} : { action: undo }) });
    }
    return answers;
  }

  /**
   * The undo for the changes in `answers`: each named by its first event, newest first. None
   * when nothing changed, or when the server named no change to take back.
   */
  function undoOf(answers: readonly Answer<unknown>[]): ToastAction | undefined {
    const changes = answers.filter((answer) => answer.changed).map((answer) => answer.events[0]);
    if (changes.length === 0 || changes.some((change) => change === undefined)) return undefined;
    const steps: Step[] = changes
      .reverse()
      .map((change) => ({ name: 'activity.undo', input: { change } }));
    return { label: 'Undo', run: () => void actAll(steps, { done: 'Undone.' }) };
  }

  return {
    board,
    /** Set when nothing on this board can be changed from the page (D-132). */
    readOnly,
    connection,
    /**
     * The board's settings, or the ones a change made on this page was answered with while
     * the board catches up: what a change to a setting is made to.
     */
    config: computed(() => savedConfig.value?.config ?? board.value?.config),
    problem,
    me,
    serverVersion,
    simulation,
    account,
    workspace,
    folder,
    /** Every project of the workspace, read afresh; refused when the board is in none. */
    home: (): Promise<Home> =>
      client.home === undefined
        ? Promise.reject(new Error('This board is in no workspace.'))
        : client.home(),
    machine,
    /** Every Clara project on this machine; refused by a board that knows of no other. */
    projects: (): Promise<ProjectCard[]> =>
      client.projects === undefined
        ? Promise.reject(new Error('This board knows of no other project.'))
        : client.projects(),
    /** The link with the key to another project's board, served by the same `clara serve`. */
    openProject: (board: string): Promise<{ link: string }> =>
      client.openProject === undefined
        ? Promise.reject(new Error('This board knows of no other project.'))
        : client.openProject(board),
    /** An address to show an attachment from; none on a board that has no server. */
    attachment: client.attachment?.bind(client),
    events,
    toasts,
    announcement,
    clock,
    inbox,
    runs,
    prs,
    chats,
    chatOn,
    /** Asks for the chats now, as after opening one. */
    refreshChats: () => askChats(0),
    /** Asks for the runs now, as after answering what an agent asked. */
    refreshRuns: () => askRuns(0),
    needs,
    needsCount,
    cards,
    byId,
    agentLines,
    start,
    stop,
    read,
    act,
    actAll,
    notify,
    dismiss,
    /** For the live region of changes made on this page, such as a card moved by keyboard. */
    say,
  };
}

export type Store = ReturnType<typeof createStore>;
