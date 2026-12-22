/**
 * What a project's home shows of the board: how its work flows, each epic's progress, what is
 * up next when no sprint is open, and how this week went against the last. Pure, so it is
 * tested without a page.
 */
import type { Card, Chat } from '../../client/types.js';

const DAY = 86_400_000;

export type FlowCounts = Record<Card['status'], number>;

/** How many tickets are at each step, epics left out since their work is their tickets'. */
export function flowOf(cards: readonly Card[]): FlowCounts {
  const counts: FlowCounts = {
    backlog: 0,
    todo: 0,
    in_progress: 0,
    blocked: 0,
    in_review: 0,
    done: 0,
  };
  for (const card of cards) if (card.type !== 'epic') counts[card.status] += 1;
  return counts;
}

export interface EpicProgress {
  id: string;
  title: string;
  done: number;
  total: number;
}

/**
 * Each epic with how much of its work is done: those with work open first, in board order,
 * then those finished. An epic with no tickets yet counts as open.
 */
export function epicsOf(cards: readonly Card[]): EpicProgress[] {
  const epics = cards.filter((card) => card.type === 'epic');
  const tally = new Map(epics.map((epic) => [epic.id, { done: 0, total: 0 }]));
  for (const card of cards) {
    if (card.type === 'epic' || card.epic === undefined) continue;
    const count = tally.get(card.epic);
    if (count === undefined) continue;
    count.total += 1;
    if (card.status === 'done') count.done += 1;
  }
  const all = epics.map((epic) => {
    const count = tally.get(epic.id) ?? { done: 0, total: 0 };
    return { id: epic.id, title: epic.title, ...count };
  });
  const finished = (epic: EpicProgress) => epic.total > 0 && epic.done === epic.total;
  return [...all.filter((epic) => !finished(epic)), ...all.filter(finished)];
}

/** The tickets to pick up next: to do, in board order, epics left out. */
export function upNext(cards: readonly Card[], most = 5): Card[] {
  return cards.filter((card) => card.status === 'todo' && card.type !== 'epic').slice(0, most);
}

export interface Week {
  /** Done in the last seven days. */
  done: number;
  /** Done in the seven days before those. */
  before: number;
  /** In progress now. */
  working: number;
  /** The middle number of days from start to done, of the work done in the last 30 days. */
  cycleDays?: number;
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** This week against the last, from when each ticket was started and finished. */
export function weekOf(cards: readonly Card[], now: number): Week {
  let done = 0;
  let before = 0;
  let working = 0;
  const cycles: number[] = [];
  for (const card of cards) {
    if (card.type === 'epic') continue;
    if (card.status === 'in_progress') working += 1;
    if (card.status !== 'done' || card.completed === undefined) continue;
    const at = Date.parse(card.completed);
    if (Number.isNaN(at) || at > now) continue;
    const ago = now - at;
    if (ago < 7 * DAY) done += 1;
    else if (ago < 14 * DAY) before += 1;
    if (ago < 30 * DAY && card.started !== undefined) {
      const from = Date.parse(card.started);
      if (!Number.isNaN(from) && from <= at) cycles.push((at - from) / DAY);
    }
  }
  const cycleDays = median(cycles);
  return { done, before, working, ...(cycleDays === undefined ? {} : { cycleDays }) };
}

/** A number of days as words: under a day reads as hours, and a day or more to one place. */
export function daysText(days: number): string {
  if (days < 1) {
    const hours = Math.max(1, Math.round(days * 24));
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  const rounded = Math.round(days * 10) / 10;
  return rounded === 1 ? '1 day' : `${rounded} days`;
}

/**
 * The first line of the brief that says something: headings, front matter, comments and
 * empty lines are passed over, and Markdown marks are taken off, since it is shown as text.
 */
export function briefLine(text: string, most = 200): string | undefined {
  let body = text.replace(/\r\n?/g, '\n');
  if (body.startsWith('---\n')) {
    const end = body.indexOf('\n---', 4);
    if (end !== -1) body = body.slice(end + 4);
  }
  body = body.replace(/<!--[\s\S]*?-->/g, '');
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith('```') || /^[-*_]{3,}$/.test(line))
      continue;
    const plain = line
      .replace(/^>\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(
        /\[\[([^\]|]*)\|?([^\]]*)\]\]/g,
        (_, target: string, shown: string) => shown || target,
      )
      .replace(/[*_`~]/g, '')
      .trim();
    if (plain === '') continue;
    return plain.length > most ? `${plain.slice(0, most - 1).trimEnd()}…` : plain;
  }
  return undefined;
}

/** What the home needs of a note from `brain.map`. */
export interface LinkedNote {
  path: string;
  title: string;
  kind: string;
  links: readonly string[];
  virtual?: true;
}

/**
 * The notes most linked, both ways, that hold something written: the hubs a person would
 * start reading from. Ties keep the map's order.
 */
export function mostLinked(
  notes: readonly LinkedNote[],
  most = 5,
): (LinkedNote & { count: number })[] {
  const count = new Map<string, number>();
  for (const note of notes) {
    for (const target of new Set(note.links)) {
      if (target === note.path) continue;
      count.set(note.path, (count.get(note.path) ?? 0) + 1);
      count.set(target, (count.get(target) ?? 0) + 1);
    }
  }
  return notes
    .filter((note) => note.virtual !== true && (count.get(note.path) ?? 0) > 0)
    .map((note) => ({ ...note, count: count.get(note.path) ?? 0 }))
    .sort((a, b) => b.count - a.count)
    .slice(0, most);
}

/** The first things to do on a new board, in the order Home lists them. */
export type FirstStep = 'brief' | 'plan' | 'ticket' | 'chat' | 'review';

export interface FirstSteps {
  steps: { key: FirstStep; done: boolean }[];
  /** False once the board is past its first steps: a ticket is done, or all are ticked. */
  show: boolean;
}

/**
 * Which first steps the board shows done (D-175): the brief is written; a plan was asked
 * for, or an epic made; a ticket made; an agent started on one; and a ticket reviewed to
 * done. Each is read from the board, so a step done another way, in a terminal or a chat,
 * ticks as well.
 */
export function firstSteps(facts: {
  brief: boolean;
  plans: number;
  cards: readonly Card[];
  chats: readonly Pick<Chat, 'role' | 'ticket'>[];
  hasTicketChat?: boolean;
  /** Hosted organizations cannot start ticket chats from the portal. */
  offersTicketChat: boolean;
}): FirstSteps {
  const { cards } = facts;
  const work = cards.filter((card) => card.type !== 'epic');
  const reviewed = work.some((card) => card.status === 'done');
  const started =
    facts.hasTicketChat ??
    facts.chats.some((chat) => chat.role === 'ticket' && Boolean(chat.ticket?.trim()));
  const done: Record<FirstStep, boolean> = {
    brief: facts.brief,
    plan: facts.plans > 0 || cards.some((card) => card.type === 'epic'),
    ticket: work.length > 0,
    chat: started,
    review: reviewed,
  };
  const steps = (['brief', 'plan', 'ticket', 'chat', 'review'] as const)
    .filter((key) => key !== 'chat' || facts.offersTicketChat)
    .map((key) => ({
      key,
      done: done[key],
    }));
  return { steps, show: !reviewed && !steps.every((step) => step.done) };
}
