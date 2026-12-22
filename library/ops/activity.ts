/**
 * The activity log as people use it: the timeline, undo (rule 15), and the "needs you"
 * list (rule 13).
 */
import { z } from 'zod';
import { ULID } from '../env.js';
import { fail } from '../errors.js';
import { activityFeed, effectiveEvents, publicOrganizationActivity } from '../log/effective.js';
import { isAgentActor } from '../model/ids.js';
import type { Event, Ticket } from '../model/types.js';
import { compareRank } from '../rules/rank.js';
import { authorOf, eventOut, idIn, ticketOut } from './common.js';
import { defineOperation } from './define.js';
import { latestUndo, undoOf } from './undo-store.js';

const PEOPLE_AND_AGENTS = ['person', 'agent'] as const;
// Agents read the log on the command line; no MCP tool needs it (D-073).
const NO_MCP = ['cli', 'rest', 'sdk'] as const;

export const activityList = defineOperation({
  name: 'activity.list',
  title: 'Show the activity log',
  description:
    'What happened on the board, newest first: every event, or those of one ticket. Undone events are left out; the undo itself is shown. A ticket `clara doctor` renumbered keeps the creation it was made with; anything else done to the shared number before the repair stays with the ticket that kept the number, since the log cannot tell which branch did it.',
  input: z.strictObject({
    ticket: idIn.optional(),
    actor: z.string().min(1).max(80).optional(),
    limit: z.number().int().min(1).max(1000).default(50),
  }),
  output: z.object({ events: z.array(eventOut), more: z.boolean() }),
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: true,
  async run(tx, input) {
    const ticket = input.ticket === undefined ? undefined : tx.ticketId(input.ticket);
    return activityFeed((await tx.log()).events, {
      ...input,
      ticket,
      ...(tx.organizationScoped ? { allow: publicOrganizationActivity } : {}),
    });
  },
});

export const activityUndo = defineOperation({
  name: 'activity.undo',
  title: 'Undo your last change',
  description:
    'Puts back the files your last change on this machine wrote, when nothing has changed them since, and records an `undone` event. Up to 50 changes back. With `change`, it takes back that change instead of the last one.',
  input: z.strictObject({
    change: z
      .string()
      .regex(ULID, 'must be the id of the first event a change recorded')
      .optional()
      .describe(
        'The change to take back, by the id of its first event; `clara log --json` shows the ids. Without it, your last change.',
      ),
  }),
  output: z.object({ op: z.string(), events: z.number(), tickets: z.array(z.string()) }),
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  undoable: false,
  async run(tx, input) {
    const local = tx.local;
    if (local === undefined) {
      throw fail(
        'UNDO_EMPTY',
        'Undo is not available here.',
        'Undo history is kept on the machine that made the change. On GitHub, revert the commit instead.',
      );
    }
    const found =
      input.change === undefined
        ? await latestUndo(local, tx.actor)
        : await undoOf(local, input.change, tx.actor);
    if (found === undefined) {
      throw input.change === undefined
        ? fail(
            'UNDO_EMPTY',
            `There is nothing for ${tx.actor} to undo.`,
            'Only changes made on this machine can be undone.',
          )
        : fail(
            'UNDO_EMPTY',
            'That change cannot be undone: it was undone already, or it is not yours.',
            'Only your own last 50 changes on this machine can be undone. `clara log` shows what happened.',
          );
    }
    const { key, record } = found;
    for (const file of record.files) {
      const current = await tx.storage.read(file.path);
      if ((current?.content ?? null) !== file.after) {
        throw fail(
          'UNDO_CHANGED',
          `${file.path} has changed since ${record.op} wrote it, so it cannot be undone.`,
          'Make the change you want by hand. `clara log` shows what happened since.',
          { path: file.path, op: record.op },
        );
      }
      tx.writeFile(file.path, file.before, current?.tag ?? null);
    }
    const cancelled = new Set(record.events);
    const tickets = [
      ...new Set(
        (await tx.log()).events
          .filter((event) => cancelled.has(event.id) && event.ticket !== undefined)
          .map((event) => event.ticket as string),
      ),
    ].sort();
    const data: Record<string, unknown> = { events: record.events, op: record.op };
    if (tickets.length > 0) data.tickets = tickets;
    tx.emit('undone', { data });
    tx.afterCommit(() => local.set(key, null));
    return { op: record.op, events: record.events.length, tickets };
  },
});

/** Mentions of `actor` that are still open: they have done nothing on the ticket since. */
function openMentions(events: readonly Event[], actor: string): Event[] {
  const open = new Map<string, Event>();
  for (const event of events) {
    const ticket = event.ticket;
    if (ticket === undefined) continue;
    if (event.actor === actor) {
      open.delete(ticket);
      continue;
    }
    const mentioned = event.data?.mentions;
    if (Array.isArray(mentioned) && mentioned.includes(actor)) open.set(ticket, event);
  }
  return [...open.values()];
}

export const activityInbox = defineOperation({
  name: 'activity.inbox',
  title: 'Show what needs you',
  description:
    'What is waiting on you: blocked tickets with a question, work in review you can approve, and comments that mention you that you have not acted on.',
  input: z.strictObject({}),
  output: z.object({
    blocked: z.array(ticketOut),
    review: z.array(ticketOut),
    mentions: z.array(z.object({ ticket: ticketOut, event: eventOut })),
  }),
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: true,
  async run(tx) {
    tx.warnUnreadable();
    const live = [...tx.liveTickets().values()].sort(compareRank);
    const events = effectiveEvents((await tx.log()).events);
    const agent = isAgentActor(tx.actor);
    const review = tx.config.review;
    const blocked = live.filter(
      (ticket) => ticket.status === 'blocked' && (!agent || ticket.assignee === tx.actor),
    );
    const canReview = (ticket: Ticket) => {
      if (ticket.status !== 'in_review') return false;
      if (!agent) return review.mode === 'human';
      if (review.mode !== 'agent') return false;
      if (review.reviewer !== null && tx.actor !== `agent:${review.reviewer}`) return false;
      return ticket.assignee !== tx.actor && authorOf(events, ticket.id) !== tx.actor;
    };
    const mentions = openMentions(events, tx.actor).flatMap((event) => {
      const ticket = tx.liveTickets().get(event.ticket as string);
      return ticket === undefined ? [] : [{ ticket, event }];
    });
    return { blocked, review: live.filter(canReview), mentions };
  },
});
