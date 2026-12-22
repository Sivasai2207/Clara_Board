/**
 * What needs the person at this page (SPEC D7, "Needs you"): the permissions agents still
 * going wait on (D-107), the questions agents are blocked on, the work waiting for their
 * review, and the comments that mention them. The server's `activity.inbox` says what there
 * is; the live board says what has happened since, so an answered question or an approved
 * review leaves the list, and the header's count, at once rather than when the inbox is next
 * asked. The permissions come from the runs on the machine serving the page (`run.list`).
 */
import type { Ticket } from '../../library/model/types.js';
import type { Ask, Card, Event } from '../client/types.js';

/** A manually blocked ticket has no question to answer; its note must not resume work. */
export function blockerQuestion(card: Card): string | undefined {
  return card.blocked_question?.trim() || card.blocked_reason?.trim() || undefined;
}

/** What `activity.inbox` answers. */
export interface Inbox {
  blocked: Ticket[];
  review: Ticket[];
  mentions: { ticket: Ticket; event: Event }[];
}

export interface Needs {
  /** What agents still going ask leave to do, oldest first; each waits a few minutes at most. */
  asks: Ask[];
  /** Blocked tickets with the question that blocks them. */
  questions: Card[];
  /** Manually blocked tickets with no question to answer. */
  blockers: Card[];
  /** Work in review the person may approve. */
  reviews: Card[];
  /** Comments naming the person, newest first, with the ticket each is on. */
  mentions: { card: Card; event: Event }[];
}

export const NOTHING_NEEDED: Needs = {
  asks: [],
  questions: [],
  blockers: [],
  reviews: [],
  mentions: [],
};

/**
 * The inbox as the board now stands. A ticket the board no longer shows, or has moved out of
 * the status it was listed for, is left out; so is a mention the person has acted on since,
 * by any change of their own to that ticket, as `activity.inbox` itself decides.
 */
export function needsOf(
  inbox: Inbox | undefined,
  cards: ReadonlyMap<string, Card>,
  events: readonly Event[],
  me: string | undefined,
  waiting: readonly Ask[] = [],
): Needs {
  const asks = [...waiting].sort((a, b) => (a.asked < b.asked ? -1 : a.asked > b.asked ? 1 : 0));
  if (inbox === undefined) return asks.length === 0 ? NOTHING_NEEDED : { ...NOTHING_NEEDED, asks };
  const still = (ticket: Ticket, status: Card['status']) => {
    const card = cards.get(ticket.id);
    return card !== undefined && card.status === status ? [card] : [];
  };
  const actedSince = (ticket: string, ts: string) => {
    const at = Date.parse(ts);
    return events.some(
      (event) => event.ticket === ticket && event.actor === me && Date.parse(event.ts) > at,
    );
  };
  const mentions = inbox.mentions
    .flatMap(({ ticket, event }) => {
      const card = cards.get(ticket.id);
      return card === undefined || actedSince(ticket.id, event.ts) ? [] : [{ card, event }];
    })
    .sort((a, b) => Date.parse(b.event.ts) - Date.parse(a.event.ts));
  const blocked = inbox.blocked.flatMap((ticket) => still(ticket, 'blocked'));
  return {
    asks,
    questions: blocked.filter((card) => blockerQuestion(card) !== undefined),
    blockers: blocked.filter((card) => blockerQuestion(card) === undefined),
    reviews: inbox.review.flatMap((ticket) => still(ticket, 'in_review')),
    mentions,
  };
}

/** How many tickets need the person: each counted once, however many reasons it has. */
export function countNeeds(needs: Needs): number {
  return new Set([
    ...needs.asks.map((ask) => ask.ticket),
    ...needs.questions.map((card) => card.id),
    ...needs.blockers.map((card) => card.id),
    ...needs.reviews.map((card) => card.id),
    ...needs.mentions.map((mention) => mention.card.id),
  ]).size;
}
