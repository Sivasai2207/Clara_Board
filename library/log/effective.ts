/**
 * What the activity log means, apart from where it is kept: which events still count after
 * undos, which ticket a renumbered creation belongs to, and what one ticket's or one person's
 * history is. Pure and free of the file formats, so the static board runs the same code in a
 * browser (D-132) that `activity.list` runs here.
 */
import type { Event } from '../model/types.js';

/** The ids an `undone` event cancels. */
export function cancelledBy(event: Event): string[] {
  const ids = event.kind === 'undone' ? event.data?.events : undefined;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

/** Every id that some `undone` event in the list cancels. */
export function cancelledIds(events: readonly Event[]): Set<string> {
  const cancelled = new Set<string>();
  for (const event of events) for (const id of cancelledBy(event)) cancelled.add(id);
  return cancelled;
}

/**
 * The events that still count: everything except what an undo cancelled. The `undone`
 * events themselves stay, because they are part of the history, and change no state.
 */
export function effectiveEvents(events: readonly Event[]): Event[] {
  const cancelled = cancelledIds(events);
  return cancelled.size === 0 ? [...events] : events.filter((event) => !cancelled.has(event.id));
}

/**
 * The ticket each `created` event belongs to after `clara doctor` renumbered it: a
 * `renumbered` event names the creation it replaces in `data.event`, and its own `ticket` is
 * the new number. A ticket renumbered again is followed to its last number, and so is the
 * `renumbered` event that a later one replaced.
 */
export function movedCreations(events: readonly Event[]): Map<string, string> {
  const replacedBy = new Map<string, Event>();
  for (const event of events) {
    const from = event.data?.event;
    if (event.kind === 'renumbered' && typeof from === 'string' && event.ticket !== undefined) {
      replacedBy.set(from, event);
    }
  }
  const owners = new Map<string, string>();
  for (const [id, first] of replacedBy) {
    let last = first;
    // Hand-edited data could make a loop; each event is followed once.
    const seen = new Set<string>();
    while (!seen.has(last.id)) {
      seen.add(last.id);
      const next = replacedBy.get(last.id);
      if (next === undefined) break;
      last = next;
    }
    owners.set(id, last.ticket as string);
  }
  return owners;
}

/**
 * True when the event belongs on a ticket's timeline. Events that touch many tickets at
 * once (an undo, a sprint closing) name them in their data instead of the `ticket` field. A
 * creation `clara doctor` renumbered belongs to the ticket it became (`moved`, from
 * `movedCreations`), not to the number it was made with.
 */
export function concerns(
  event: Event,
  ticket: string,
  moved: ReadonlyMap<string, string> = new Map(),
): boolean {
  const owner = moved.get(event.id);
  if (owner !== undefined) return owner === ticket;
  if (event.ticket === ticket) return true;
  const data = event.data;
  if (data === undefined) return false;
  for (const key of ['tickets', 'done', 'returned'] as const) {
    const list = data[key];
    if (Array.isArray(list) && list.includes(ticket)) return true;
  }
  return false;
}

/** The organization timeline is a project work feed, not the private time/audit stream. */
export function publicOrganizationActivity(event: Pick<Event, 'kind'>): boolean {
  const kind = event.kind;
  return (
    !kind.startsWith('worklog_') &&
    !kind.startsWith('timer_') &&
    kind !== 'config_changed' &&
    kind !== 'verified'
  );
}

/** What `activityFeed` is asked for: every event, or one ticket's, or one actor's. */
export interface FeedAsk {
  /** A ticket id as the board writes it, `GEN-12`. */
  ticket?: string | undefined;
  actor?: string | undefined;
  limit: number;
  /** Apply authorization before slicing and computing whether more visible events remain. */
  allow?(event: Event): boolean;
}

/**
 * What happened, newest first: every event, or those of one ticket or one actor, at most
 * `limit` of them, and whether there were more. Undone events are left out; the undo itself
 * is shown.
 */
export function activityFeed(
  events: readonly Event[],
  ask: FeedAsk,
): { events: Event[]; more: boolean } {
  const effective = effectiveEvents(events);
  const moved = movedCreations(effective);
  const matched = effective.filter(
    (event) =>
      (ask.ticket === undefined || concerns(event, ask.ticket, moved)) &&
      (ask.actor === undefined || event.actor === ask.actor) &&
      (ask.allow === undefined || ask.allow(event)),
  );
  matched.reverse();
  return { events: matched.slice(0, ask.limit), more: matched.length > ask.limit };
}
