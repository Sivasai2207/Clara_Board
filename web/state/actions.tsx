/**
 * The changes a person makes to a ticket from anywhere on the page: a card's menu, the
 * keyboard (`s`, `a`, `p`), the palette or the ticket panel all come here, so a move reads
 * and rolls back the same way whichever door it came through.
 */
import { HELD_STATUSES } from '../../library/rules/claims.js';
import type { Ask, CallError, Card, Landed } from '../client/types.js';
import { PriorityIcon, StatusIcon } from '../icons.js';
import {
  actorName,
  assigneeName,
  isAgent,
  PRIORITIES,
  priorityLabel,
  STATUSES,
  type Status,
  statusLabel,
} from '../lib/format.js';
import { type Clara, canChange } from './context.js';
import { isRefusal } from './store.js';
import type { Choice } from './ui.js';

/**
 * What a move does to a card as the board will record it: a person who moves an unheld
 * ticket into work holds it.
 */
export function moveChange(clara: Clara, card: Card, to: Status): Partial<Card> {
  const change: Partial<Card> = { status: to };
  const me = clara.store.me.value;
  if (
    HELD_STATUSES.includes(to) &&
    card.assignee === undefined &&
    card.type !== 'epic' &&
    me !== undefined
  ) {
    change.assignee = me;
  }
  return change;
}

/** Moves a ticket, showing it in its new column at once, with an undo in the toast. */
export function moveTicket(clara: Clara, card: Card, to: Status) {
  const change = moveChange(clara, card, to);
  return clara.store.act(
    'ticket.move',
    { id: card.id, to },
    {
      optimistic: [{ id: card.id, change }],
      done: `Moved ${card.id} to ${statusLabel(to)}.`,
      undo: true,
    },
  );
}

export function assignTicket(clara: Clara, card: Card, assignee: string | null) {
  return clara.store.act(
    'ticket.assign',
    { id: card.id, assignee },
    {
      optimistic: [{ id: card.id, change: { assignee: assignee ?? undefined } }],
      done:
        assignee === null
          ? `${card.id} is unassigned.`
          : `Assigned ${card.id} to ${assigneeName(clara.store.board.value, assignee)}.`,
      undo: true,
    },
  );
}

/**
 * The reason typed on the ticket's page for its next sprint, points or priority change, as
 * `why`, cleared once taken so it goes with one change only.
 */
export function takeWhy(clara: Clara, id: string): { why?: string } {
  const typed = clara.ui.why.value;
  if (typed === undefined || typed.id !== id) return {};
  clara.ui.why.value = undefined;
  const why = typed.text.trim();
  return why === '' ? {} : { why };
}

export function setPriority(clara: Clara, card: Card, priority: Card['priority']) {
  return clara.store.act(
    'ticket.update',
    { id: card.id, priority, ...takeWhy(clara, card.id) },
    {
      optimistic: [{ id: card.id, change: { priority } }],
      done: `Set ${card.id} to ${priorityLabel(priority)}.`,
      undo: true,
    },
  );
}

/**
 * Answers the question a ticket is blocked on, which sends it back to work. True when the
 * board took the answer, so the box it was typed in can close.
 */
export async function answerTicket(clara: Clara, card: Card, answer: string): Promise<boolean> {
  const result = await clara.store.act(
    'ticket.answer',
    { id: card.id, answer },
    {
      optimistic: [
        {
          id: card.id,
          change: { status: 'in_progress', blocked_question: undefined, blocked_reason: undefined },
        },
      ],
      done: `Answered ${card.id}; it is back in progress.`,
    },
  );
  return !isRefusal(result);
}

/** What approving did, in a sentence: done, and how the work landed when it did (D-115). */
export function approvedSaying(id: string, landed: Landed | undefined): string {
  if (landed?.how === 'epic') {
    // Under `land_per: epic`, the work waits on the epic's branch (D-179).
    const epic = landed.landed;
    if (epic?.how === 'pr')
      return `Approved ${id}; ${landed.epic} is finished, and its pull request is open.`;
    if (epic?.how === 'merge')
      return `Approved ${id}; ${landed.epic} is finished, and merged into ${epic.base}.`;
    return `Approved ${id} and merged it into ${landed.target}.`;
  }
  if (landed?.how === 'merge') return `Approved ${id} and merged it into ${landed.base}.`;
  if (landed?.how === 'pr-merge')
    return `Approved ${id} and merged pull request #${landed.number}.`;
  if (landed?.how === 'pr') {
    return landed.existed
      ? `Approved ${id}; its pull request was open already.`
      : `Approved ${id} and opened a pull request.`;
  }
  return `Approved ${id}; it is done.`;
}

/**
 * Accepts work in review, which makes it done; through `clara serve` it also lands the work
 * as `conductor.on_approve` says. An author never approves its own (D2).
 */
export async function approveTicket(clara: Clara, card: Card): Promise<boolean> {
  const result = await clara.store.act<{ landed?: Landed }>(
    'ticket.approve',
    { id: card.id },
    { optimistic: [{ id: card.id, change: { status: 'done' } }] },
  );
  if (isRefusal(result)) return false;
  const landed = result.value.landed;
  // Only a web address opens; anything else gh said stays out of the page.
  const opened = landed?.how === 'epic' ? landed.landed : landed;
  const url =
    (opened?.how === 'pr' || opened?.how === 'pr-merge') && opened.url.startsWith('https://')
      ? opened.url
      : undefined;
  clara.store.notify({
    tone: 'info',
    message: approvedSaying(card.id, landed),
    ...(landed !== undefined && 'left' in landed && landed.left !== undefined
      ? { hint: landed.left }
      : {}),
    ...(url !== undefined
      ? { action: { label: 'Open pull request', run: () => openOutside(url) } }
      : {}),
  });
  return true;
}

/** Opens an address in a new tab that cannot reach back to this page. */
function openOutside(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Allows or denies what an agent asked leave to do (D8, D-107): the run waiting on it goes on,
 * or is told no, at once. The runs are asked again so the question leaves the page.
 */
export async function answerAsk(clara: Clara, ask: Ask, allow: boolean): Promise<boolean> {
  const result = await clara.store.act('run.answer', { id: ask.ticket, allow, ask: ask.id });
  // Answered or not: a question the run withdrew, or someone answered first, leaves the list.
  clara.store.refreshRuns();
  if (isRefusal(result)) return false;
  clara.store.notify({
    tone: 'info',
    message: `${allow ? 'Allowed' : 'Denied'} ${actorName(ask.agent)} on ${ask.ticket}.`,
  });
  return true;
}

/** Asks a run going on the machine serving the page to stop; its conductor ends it. */
export async function stopRun(clara: Clara, run: { id: string; ticket: string }): Promise<boolean> {
  const result = await clara.store.act('run.stop', { run: run.id });
  clara.store.refreshRuns();
  if (isRefusal(result)) return false;
  clara.store.notify({
    tone: 'info',
    message: `Asked ${run.ticket}'s run to stop. It ends when its agent next pauses.`,
  });
  return true;
}

/** Sends work in review back to its holder with a note on what to change. */
export async function requestChanges(clara: Clara, card: Card, note: string): Promise<boolean> {
  const result = await clara.store.act(
    'ticket.request_changes',
    { id: card.id, note },
    {
      optimistic: [{ id: card.id, change: { status: 'in_progress' } }],
      done: `Sent ${card.id} back for changes.`,
    },
  );
  return !isRefusal(result);
}

/** Comments on a ticket, as a reply to whoever mentioned the person there. */
export async function commentOn(clara: Clara, card: Card, text: string): Promise<boolean> {
  const result = await clara.store.act(
    'ticket.comment',
    { id: card.id, text },
    { done: `Commented on ${card.id}.` },
  );
  return !isRefusal(result);
}

/**
 * Changes some of a ticket's fields, shown on its card at once. `input` is what
 * `ticket.update` takes, where `null` clears a field; `shown` is how the card looks after.
 * True when the board took it.
 */
export async function updateTicket(
  clara: Clara,
  id: string,
  input: Record<string, unknown>,
  shown: Partial<Card>,
  done: string,
): Promise<boolean> {
  const result = await clara.store.act(
    'ticket.update',
    { id, ...input },
    { optimistic: [{ id, change: shown }], done, undo: true },
  );
  return !isRefusal(result);
}

/**
 * Saves a ticket's text, edited from `base`. When someone else changed the text since, the
 * board refuses (STALE_EDIT) and the refusal comes back, so the editor keeps what was typed.
 */
export async function saveBody(
  clara: Clara,
  id: string,
  body: string,
  base: string,
  shown: Partial<Card> = {},
): Promise<true | CallError> {
  const result = await clara.store.act(
    'ticket.update',
    { id, body, base },
    { optimistic: [{ id, change: shown }], quiet: true },
  );
  return isRefusal(result) ? result : true;
}

export type LinkKind = 'depends_on' | 'relates' | 'duplicates';

/** Links two tickets, or takes a link away. A dependency loop is refused by the board. */
export async function linkTickets(
  clara: Clara,
  id: string,
  kind: LinkKind,
  target: string,
  on: boolean,
): Promise<boolean> {
  const result = await clara.store.act(
    on ? 'ticket.link' : 'ticket.unlink',
    { id, kind, target },
    {
      done: on
        ? kind === 'depends_on'
          ? `${id} now depends on ${target}.`
          : `Linked ${id} to ${target}.`
        : kind === 'depends_on'
          ? `${id} no longer depends on ${target}.`
          : `Unlinked ${id} from ${target}.`,
      undo: true,
    },
  );
  return !isRefusal(result);
}

/** Turns down work in review: back to todo with nobody on it, and the note says why. */
export async function rejectTicket(clara: Clara, card: Card, note: string): Promise<boolean> {
  const result = await clara.store.act(
    'ticket.reject',
    { id: card.id, note },
    {
      optimistic: [{ id: card.id, change: { status: 'todo', assignee: undefined } }],
      done: `Rejected ${card.id}; it is back in todo.`,
    },
  );
  return !isRefusal(result);
}

/** Takes a ticket off the board, keeping its history; restoring brings it back. */
export async function archiveTicket(clara: Clara, id: string, on: boolean): Promise<boolean> {
  const result = await clara.store.act(
    on ? 'ticket.archive' : 'ticket.restore',
    { id },
    { done: on ? `Archived ${id}.` : `Restored ${id} to the board.`, undo: on },
  );
  return !isRefusal(result);
}

export function statusChoices(clara: Clara, card: Card): Choice[] {
  return STATUSES.map((status) => ({
    id: `status-${status}`,
    label: statusLabel(status),
    keywords: status,
    icon: <StatusIcon status={status} />,
    current: card.status === status,
    run: () => {
      if (card.status !== status) void moveTicket(clara, card, status);
    },
  }));
}

/** Everyone who can hold a ticket: the board's people, its agents, and whoever is here. */
export function assignees(clara: Clara): string[] {
  const board = clara.store.board.value;
  const people = new Set(board?.config.people ?? []);
  const me = clara.store.me.value;
  if (me !== undefined && !isAgent(me)) people.add(me);
  const agents = (board?.agents ?? []).map((agent) => `agent:${agent.name}`);
  return [...[...people].sort((a, b) => a.localeCompare(b)), ...agents];
}

export function assigneeChoices(clara: Clara, card: Card): Choice[] {
  const me = clara.store.me.value;
  const choices: Choice[] = [
    {
      id: 'assignee-none',
      label: 'Nobody',
      keywords: 'unassigned none',
      current: card.assignee === undefined,
      run: () => {
        if (card.assignee !== undefined) void assignTicket(clara, card, null);
      },
    },
  ];
  for (const actor of assignees(clara)) {
    const login = clara.store.board.value?.assigneeLabels?.[actor]?.login;
    choices.push({
      id: `assignee-${actor}`,
      label: assigneeName(clara.store.board.value, actor),
      keywords: login ? actor + ' @' + login : actor,
      group: isAgent(actor) ? 'Agents' : 'People',
      ...(actor === me ? { hint: 'you' } : {}),
      current: card.assignee === actor,
      run: () => {
        if (card.assignee !== actor) void assignTicket(clara, card, actor);
      },
    });
  }
  return choices;
}

export function priorityChoices(clara: Clara, card: Card): Choice[] {
  return PRIORITIES.map((priority) => ({
    id: `priority-${priority}`,
    label: priorityLabel(priority),
    keywords: priority,
    icon: <PriorityIcon priority={priority} />,
    current: card.priority === priority,
    run: () => {
      if (card.priority !== priority) void setPriority(clara, card, priority);
    },
  }));
}

export type PickerKind = 'status' | 'assignee' | 'priority';

const PICKERS: Record<
  PickerKind,
  { title: (id: string) => string; placeholder: string; choices: typeof statusChoices }
> = {
  status: {
    title: (id) => `Status of ${id}`,
    placeholder: 'Move to…',
    choices: statusChoices,
  },
  assignee: {
    title: (id) => `Assign ${id}`,
    placeholder: 'Assign to…',
    choices: assigneeChoices,
  },
  priority: {
    title: (id) => `Priority of ${id}`,
    placeholder: 'Set priority…',
    choices: priorityChoices,
  },
};

/**
 * Opens a picker for one ticket. Says nothing and opens nothing when the ticket is gone, or
 * when the board cannot be changed: every picker here changes the ticket.
 */
export function openPicker(clara: Clara, kind: PickerKind, id: string): boolean {
  if (!canChange(clara)) return false;
  const card = clara.store.byId.value.get(id);
  if (card === undefined) return false;
  const picker = PICKERS[kind];
  const liveRoster = kind === 'assignee' && clara.store.board.value?.assigneeLabels !== undefined;
  const original = liveRoster ? [] : picker.choices(clara, card);
  clara.ui.picker.value = {
    title: picker.title(card.id),
    placeholder: picker.placeholder,
    get choices() {
      // Project membership may change while the Edit assignee dialog stays open.
      if (liveRoster) {
        const current = clara.store.byId.value.get(id);
        return current && canChange(clara) ? assigneeChoices(clara, current) : [];
      }
      return original;
    },
  };
  return true;
}
