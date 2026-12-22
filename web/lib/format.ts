import type { BoardValue } from '../client/types.js';
import { organizationActor } from '../state/organization.js';
/**
 * Words and numbers as the web app writes them (docs/DESIGN.md, "Words"): statuses named the
 * way the CLI names them, agents by their profile name, recent times relative.
 */

import { tokenAmount } from '../../library/format/tokens.js';
import { PRIORITIES, STATUSES, type Status } from '../../library/model/types.js';

export type { Status };
export { PRIORITIES, STATUSES };

const STATUS_LABELS: Record<Status, string> = {
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In progress',
  blocked: 'Blocked',
  in_review: 'In review',
  done: 'Done',
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as Status] ?? status;
}

const PRIORITY_LABELS: Record<string, string> = {
  p0: 'Urgent',
  p1: 'High',
  p2: 'Medium',
  p3: 'Low',
};

export function priorityLabel(priority: string): string {
  const word = PRIORITY_LABELS[priority];
  return word === undefined ? priority : `${word} (${priority.toUpperCase()})`;
}

export function isAgent(actor: string | undefined): boolean {
  return actor?.startsWith('agent:') === true;
}

/** `agent:claude` reads "claude"; a person reads as their name. */
export function actorName(actor: string): string {
  return isAgent(actor) ? actor.slice('agent:'.length) : (organizationActor(actor) ?? actor);
}

export function assigneeName(board: BoardValue | undefined, actor: string): string {
  return board?.assigneeLabels === undefined || isAgent(actor)
    ? actorName(actor)
    : (board.assigneeLabels[actor]?.display ?? actor);
}

/** Up to two letters for a person's mark, one for an agent's. */
export function initials(actor: string): string {
  const name = actorName(actor);
  if (isAgent(actor)) return (name[0] ?? '?').toUpperCase();
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]?.[0]}${parts[1]?.[0]}` : name.slice(0, 2);
  return letters.toUpperCase();
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "4 min ago", "3 h ago", "2 d ago", then the date. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const ago = Math.max(0, now - then);
  if (ago < MINUTE) return 'just now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
  if (ago < 14 * DAY) return `${Math.floor(ago / DAY)} d ago`;
  return shortDate(iso);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-11-17` or a timestamp reads "17 Nov 2026". */
export function shortDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (match === null) return iso;
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

/**
 * Two dates as a span, saying the month and year once where they are shared: "16–20 Nov 2026",
 * "28 Nov – 4 Dec 2026", "29 Dec 2026 – 9 Jan 2027". One date alone reads "from" or "until" it.
 */
export function dateSpan(start: string | undefined, end: string | undefined): string | undefined {
  if (start === undefined) return end === undefined ? undefined : `Until ${shortDate(end)}`;
  if (end === undefined) return `From ${shortDate(start)}`;
  const [from, to] = [shortDate(start).split(' '), shortDate(end).split(' ')];
  if (from.length !== 3 || to.length !== 3) return `${shortDate(start)} – ${shortDate(end)}`;
  if (from[2] !== to[2]) return `${from.join(' ')} – ${to.join(' ')}`;
  if (from[1] !== to[1]) return `${from[0]} ${from[1]} – ${to.join(' ')}`;
  if (from[0] === to[0]) return to.join(' ');
  return `${from[0]}–${to.join(' ')}`;
}

/** The full time for a title attribute, in the reader's own zone. */
export function fullTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/** A moment in the reader's own zone, as the timeline shows it: "17 Nov 2026, 14:05". */
export function stampTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * A moment in UTC, the same for every reader: "17 Nov 2026, 14:05". For a time the page
 * states rather than one it counts from, such as when a snapshot was taken.
 */
export function utcStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const utc = date.toISOString();
  return `${shortDate(utc)}, ${utc.slice(11, 16)}`;
}

/** "CLA-2", "CLA-2 and CLA-3", "CLA-2, CLA-3 and CLA-4". */
export function andList(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export { tokenAmount };

/** "1 token", "1.2k tokens". */
export function tokenWord(count: number): string {
  return `${tokenAmount(count)} ${count === 1 ? 'token' : 'tokens'}`;
}

/**
 * The browser tab's title: the project, and in front the number of tickets waiting on the
 * person, so a tab in the background still says when it is wanted.
 */
export function tabTitle(waiting: number, project?: string): string {
  const name = project === undefined || project === '' ? 'Clara' : `${project} · Clara`;
  return waiting > 0 ? `(${waiting}) ${name}` : name;
}

/** How many of a ticket's acceptance criteria are ticked, as a sentence for a reviewer. */
export function criteriaMet(done: number, total: number): string {
  if (total === 0) return 'No acceptance criteria.';
  if (total === 1) {
    return done === 1
      ? 'Its one acceptance criterion is met.'
      : 'Its one acceptance criterion is not met yet.';
  }
  return done === total
    ? `All ${total} acceptance criteria met.`
    : `${done} of ${total} acceptance criteria met.`;
}

/** A field name as a sentence-case label: `blocked_reason` reads "Blocked reason". */
export function fieldLabel(name: string): string {
  const words = name.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A piece of a message: plain words, or a command it quotes. `at` is where it starts. */
export interface Span {
  text: string;
  code: boolean;
  at: number;
}

/**
 * A message as the board words it, for a terminal as much as a page: what it puts between
 * backticks, such as `clara config`, is a command, to be shown as code. When the backticks do
 * not pair up, the message is all words, as written.
 */
export function spans(text: string): Span[] {
  const parts = text.split('`');
  if (parts.length < 3 || parts.length % 2 === 0) return [{ text, code: false, at: 0 }];
  const out: Span[] = [];
  let at = 0;
  parts.forEach((part, index) => {
    if (part !== '') out.push({ text: part, code: index % 2 === 1, at });
    at += part.length + 1;
  });
  return out;
}
