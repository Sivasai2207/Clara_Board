/** `tickets/GEN-12.md`: read and written. */
import { TICKET_KEYS, ticketFrontSchema } from '../model/schemas.js';
import type { Ticket } from '../model/types.js';
import { canonicalTimestamp, unique } from '../model/values.js';
import { frontEntries, readFront, writeDocument } from './frontmatter.js';

const OPTIONS = { what: 'ticket', keys: TICKET_KEYS, textKeys: ['pr'] } as const;

/** Validated timestamps always have a canonical form, so the cast is safe. */
function stamp(text: string): string {
  return canonicalTimestamp(text) as string;
}

/** Reads a ticket file. Throws `PARSE_ERROR` saying which fields are wrong. */
export function parseTicket(text: string): Ticket {
  const { front, extra, body } = readFront(text, ticketFrontSchema, OPTIONS);
  const created = stamp(front.created);
  const ticket: Ticket = {
    id: front.id,
    title: front.title,
    type: front.type,
    status: front.status,
    priority: front.priority,
    labels: unique(front.labels),
    depends_on: unique(front.depends_on),
    links: { relates: unique(front.links.relates), duplicates: unique(front.links.duplicates) },
    rank: front.rank,
    created,
    updated: front.updated === undefined ? created : stamp(front.updated),
    body,
  };
  if (front.points !== undefined) ticket.points = front.points;
  if (front.estimate_minutes !== undefined) ticket.estimate_minutes = front.estimate_minutes;
  if (front.assignee !== undefined) ticket.assignee = front.assignee;
  if (front.epic !== undefined) ticket.epic = front.epic;
  if (front.parent !== undefined) ticket.parent = front.parent;
  if (front.sprint !== undefined) ticket.sprint = front.sprint;
  if (front.release !== undefined) ticket.release = front.release;
  if (front.due !== undefined) ticket.due = front.due;
  if (front.branch !== undefined) ticket.branch = front.branch;
  if (front.pr !== undefined) ticket.pr = front.pr;
  if (front.model !== undefined) ticket.model = front.model;
  if (front.effort !== undefined) ticket.effort = front.effort;
  if (front.repos !== undefined && front.repos.length > 0) ticket.repos = unique(front.repos);
  if (front.blocked_reason !== undefined) ticket.blocked_reason = front.blocked_reason;
  if (front.blocked_question !== undefined) ticket.blocked_question = front.blocked_question;
  if (front.started !== undefined) ticket.started = stamp(front.started);
  if (front.completed !== undefined) ticket.completed = stamp(front.completed);
  if (front.refined !== undefined) ticket.refined = stamp(front.refined);
  if (front.origin !== undefined) ticket.origin = front.origin;
  if (extra) ticket.extra = extra;
  return ticket;
}

/**
 * Writes a ticket file. The same ticket always gives the same bytes: fixed key order, empty
 * lists and unset fields left out, unknown keys after the known ones.
 */
export function serializeTicket(ticket: Ticket): string {
  const links: Record<string, string[]> = {};
  if (ticket.links.relates.length > 0) links.relates = ticket.links.relates;
  if (ticket.links.duplicates.length > 0) links.duplicates = ticket.links.duplicates;
  const front: Record<string, unknown> = {
    ...ticket,
    labels: ticket.labels.length > 0 ? ticket.labels : undefined,
    depends_on: ticket.depends_on.length > 0 ? ticket.depends_on : undefined,
    links: Object.keys(links).length > 0 ? links : undefined,
    rank: ticket.rank === '' ? undefined : ticket.rank,
    repos: ticket.repos !== undefined && ticket.repos.length > 0 ? ticket.repos : undefined,
  };
  return writeDocument(frontEntries(TICKET_KEYS, front, ticket.extra), ticket.body);
}
