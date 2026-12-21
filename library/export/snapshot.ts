/**
 * The static board's snapshot (D12, D-132): the board at one moment, with everything the web
 * app asks of it already answered. `clara export --static` takes one and writes it into the
 * page; the page answers from it instead of from a server.
 *
 * Three kinds of answer live here. The board itself and the whole activity log are kept as
 * they are. The readings a page cannot work out on its own, such as a ticket's text and
 * commits, the insights and the forecasts, are asked once each, now, through the same
 * operations the server runs. What the page can work out, it does, with the same code: the
 * query engine for a filter, the replayer for a past moment, the feed for the activity log
 * (`library/query/tickets.ts`, `library/log/replay.ts`, `library/log/effective.ts`).
 *
 * This module holds no schema and reads no files, so the page can import `answerKey`.
 */
import { isClaraError } from '../errors.js';
import type { Event } from '../model/types.js';

/** The id of the element that holds the snapshot; the page looks for it to know it is static. */
export const SNAPSHOT_ELEMENT = 'clara-snapshot';

/** Bumped when a snapshot changes in a way an older page could not read. */
export const SNAPSHOT_FORMAT = 1;

/** The windows the insights view offers, in days: each is asked for once (D-132). */
export const INSIGHT_WINDOWS = [14, 28, 90] as const;

/** What one operation answered: its value, or the refusal a person would have seen. */
export type SnapshotAnswer =
  | { value: unknown }
  | { error: { code: string; message: string; hint: string } };

export interface Snapshot {
  format: typeof SNAPSHOT_FORMAT;
  /** When it was taken, as an ISO timestamp. */
  at: string;
  /** The commit the repository was at, when it is a git repository. */
  commit?: string;
  /** The version of Clara that took it. */
  clara: string;
  /** What `board.get` answered. */
  board: unknown;
  /** The whole activity log, oldest first, undone events and all. */
  events: Event[];
  /** By `answerKey`. */
  answers: Record<string, SnapshotAnswer>;
}

/**
 * The key an answer is kept under: the operation's name and its input as JSON, with the
 * input's keys in order and anything undefined left out, so the page and the export write
 * the same key for the same question however its object was built.
 */
export function answerKey(name: string, input: Readonly<Record<string, unknown>> = {}): string {
  const keys = Object.keys(input)
    .filter((key) => input[key] !== undefined)
    .sort();
  return `${name} ${JSON.stringify(input, keys)}`;
}

/** Asks one read-only operation by name, as the person exporting. */
export type Ask = (name: string, input: Record<string, unknown>) => Promise<unknown>;

/** The questions the page asks that only the operations can answer, in a fixed order. */
async function questions(
  ask: Ask,
  board: BoardShape,
): Promise<[string, Record<string, unknown>][]> {
  const asked: [string, Record<string, unknown>][] = [['time.report', {}]];
  // Every ticket a page can open: the live ones, and the archived ones the log links to.
  const every = (await ask('ticket.list', { query: '', archived: true })) as {
    tickets: { id: string }[];
  };
  for (const { id } of every.tickets) asked.push(['ticket.get', { id }]);
  for (const days of INSIGHT_WINDOWS) {
    asked.push(['insights.flow', { days }]);
    asked.push(['insights.forecast', { history_days: days }]);
    asked.push(['insights.scorecard', { since: `${days}d` }]);
    asked.push(['insights.work', { days }]);
  }
  for (const { id } of board.sprints) {
    asked.push(['sprint.burndown', { id }]);
    asked.push(['insights.forecast', { sprint: id }]);
  }
  for (const { id, type } of board.tickets) {
    if (type === 'epic') asked.push(['insights.forecast', { query: `epic:${id}` }]);
  }
  return asked;
}

/** The parts of `board.get`'s answer the snapshot reads. */
interface BoardShape {
  tickets: { id: string; type: string }[];
  sprints: { id: string }[];
}

/** Asks, and keeps a refusal as the answer: the page shows it where the reading would be. */
async function answer(ask: Ask, name: string, input: Record<string, unknown>) {
  try {
    return { value: await ask(name, input) };
  } catch (error) {
    if (!isClaraError(error)) throw error;
    return { error: { code: error.code, message: error.message, hint: error.hint } };
  }
}

/**
 * Takes a snapshot of the board: asks every question the page will ask that it cannot answer
 * itself, one at a time, so the numbers all come from one reading of the board.
 */
export async function takeSnapshot(
  ask: Ask,
  parts: { at: string; commit?: string | undefined; clara: string; events: readonly Event[] },
): Promise<Snapshot> {
  const board = (await ask('board.get', {})) as BoardShape;
  const answers: Record<string, SnapshotAnswer> = {};
  const keep = async (name: string, input: Record<string, unknown>) => {
    const key = answerKey(name, input);
    answers[key] ??= await answer(ask, name, input);
    return answers[key];
  };
  for (const [name, input] of await questions(ask, board)) await keep(name, input);
  // The docs: each list, then everything on it.
  const notes = await keep('knowledge.list', {});
  if ('value' in notes) {
    for (const { kind, name } of (notes.value as { notes: { kind: string; name: string }[] })
      .notes) {
      await keep('knowledge.get', { kind, name });
    }
  }
  const pages = await keep('knowledge.pages', {});
  if ('value' in pages) {
    for (const { name } of (pages.value as { pages: { name: string }[] }).pages) {
      await keep('knowledge.page', { name });
    }
  }
  return {
    format: SNAPSHOT_FORMAT,
    at: parts.at,
    ...(parts.commit !== undefined && { commit: parts.commit }),
    clara: parts.clara,
    board,
    events: [...parts.events],
    answers,
  };
}
