import { effectiveEvents } from '../log/effective.js';
import type { Event, Ticket } from '../model/types.js';

export interface Interval {
  start: string;
  end: string;
}
export interface Worklog {
  id: string;
  revision: string;
  ticket: string;
  actor: string;
  date: string;
  minutes: number;
  note: string;
  source: 'manual' | 'timer';
  timezone: string;
  /** Frozen primary reporting team; null means explicitly unassigned. Older logs omit it. */
  team_id?: string | null;
  timer_id?: string;
  intervals?: Interval[];
}
export interface Timer {
  id: string;
  ticket: string;
  actor: string;
  start: string;
  timezone: string;
  intervals: Interval[];
  stopped?: string;
}
export interface TimeTicket {
  id: string;
  title: string;
  status: string;
  type: string;
  epic?: string;
  parent?: string;
  sprint?: string;
  labels: string[];
  estimate_minutes?: number;
  archived: boolean;
}
export interface TimeState {
  logs: Worklog[];
  timers: Timer[];
  timezone: string;
  target?: number;
  requests: Map<string, string>;
  /** Strong payload identity for new requests; historic entries predate this field. */
  requestFingerprints: Map<string, string>;
}
export interface TimeData {
  logs: Worklog[];
  timer?: Timer;
  timezone: string;
  target?: number;
  today: string;
  tickets: TimeTicket[];
}
export function localDate(instant: Date | string, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (key: string) => parts.find((p) => p.type === key)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export function validDate(s: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
export function dayAdd(s: string, n: number): string {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function monday(s: string): string {
  return dayAdd(s, -((new Date(`${s}T00:00:00Z`).getUTCDay() + 6) % 7));
}
export function duration(text: string): number | undefined {
  const s = text.trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^(?:(\d+)\s*h\s*)?(?:(\d+)\s*m)?$/i.exec(s);
  if (!m || (!m[1] && !m[2])) return undefined;
  return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
}
export function hm(n: number): string {
  return n === 0
    ? '0m'
    : [Math.floor(n / 60) ? `${Math.floor(n / 60)}h` : '', n % 60 ? `${n % 60}m` : '']
        .filter(Boolean)
        .join(' ');
}
export function elapsed(t: Timer, now: string): number {
  return (
    t.intervals.reduce((s, i) => s + Math.max(0, Date.parse(i.end) - Date.parse(i.start)), 0) +
    (t.stopped ? 0 : Math.max(0, Date.parse(now) - Date.parse(t.start)))
  );
}
export function foldTime(events: readonly Event[]): TimeState {
  const logs = new Map<string, Worklog>(),
    timers = new Map<string, Timer>(),
    requests = new Map<string, string>(),
    requestFingerprints = new Map<string, string>(),
    seen = new Set<string>();
  let timezone = 'America/New_York',
    target: number | undefined;
  for (const e of effectiveEvents(events)) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const d = e.data ?? {};
    const req = typeof d.request_id === 'string' ? `${e.actor}:${d.request_id}` : undefined;
    if (req && requests.has(req)) continue;
    if (e.kind === 'time_settings_changed') {
      timezone = String(d.timezone);
      target = typeof d.target === 'number' ? d.target : undefined;
    } else if (e.kind === 'worklog_added') {
      const l = d.log as Worklog;
      if (!l || logs.has(l.id)) continue;
      logs.set(l.id, { ...l, revision: e.id });
      if (l.timer_id && timers.get(e.actor)?.id === l.timer_id) timers.delete(e.actor);
    } else if (e.kind === 'worklog_edited') {
      const l = d.log as Worklog;
      if (!l || !logs.has(l.id)) continue;
      logs.set(l.id, { ...l, revision: e.id });
    } else if (e.kind === 'worklog_deleted') logs.delete(String(d.log_id));
    else if (
      e.kind === 'timer_started' ||
      e.kind === 'timer_stopped' ||
      e.kind === 'timer_resumed'
    ) {
      const t = d.timer as Timer;
      if (!t) continue;
      timers.set(e.actor, t);
    } else if (e.kind === 'timer_discarded') timers.delete(e.actor);
    else continue;
    if (req) {
      requests.set(req, e.kind);
      if (typeof d.request_fingerprint === 'string')
        requestFingerprints.set(req, d.request_fingerprint);
    }
  }
  return {
    logs: [...logs.values()].sort(
      (a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id),
    ),
    timers: [...timers.values()],
    requests,
    requestFingerprints,
    timezone,
    ...(target === undefined ? {} : { target }),
  };
}
// Find local midnight by binary search in UTC; no assumption that every local day is 24h.
function nextBoundary(ms: number, tz: string): number {
  const date = localDate(new Date(ms), tz);
  let low = ms,
    high = ms + 36 * 3600000;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (localDate(new Date(mid), tz) === date) low = mid;
    else high = mid;
  }
  return high;
}
export function allocations(l: Worklog, tz = l.timezone): { date: string; minutes: number }[] {
  if (!l.intervals?.length) return [{ date: l.date, minutes: l.minutes }];
  const ms = new Map<string, number>();
  for (const i of l.intervals) {
    let a = Date.parse(i.start);
    const end = Date.parse(i.end);
    while (a < end) {
      const b = Math.min(end, nextBoundary(a, tz));
      const date = localDate(new Date(a), tz);
      ms.set(date, (ms.get(date) ?? 0) + b - a);
      a = b;
    }
  }
  const total = [...ms.values()].reduce((s, v) => s + v, 0);
  if (total <= 0) return [{ date: l.date, minutes: l.minutes }];
  let accum = 0,
    assigned = 0;
  return [...ms.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => {
      accum += v;
      const rounded = Math.round((accum * l.minutes) / total);
      const minutes = rounded - assigned;
      assigned = rounded;
      return { date, minutes };
    })
    .filter((x) => x.minutes > 0);
}
/** Resolves a ticket's inherited epic without counting a nested task twice. */
export function scopeEpic(ticket: TimeTicket, tickets: readonly TimeTicket[]): string | undefined {
  let cursor: TimeTicket | undefined = ticket;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.type === 'epic') return cursor.id;
    if (cursor.epic) return cursor.epic;
    const parent: string | undefined = cursor.parent;
    cursor = parent ? tickets.find((t) => t.id === parent) : undefined;
  }
  return undefined;
}
export function summarize(
  data: TimeData,
  start: string,
  end: string,
  tickets = data.tickets,
  actor = '',
) {
  const ids = new Set(tickets.map((t) => t.id));
  const logs = data.logs.filter((l) => ids.has(l.ticket) && (!actor || l.actor === actor));
  const entries = logs.flatMap((log) =>
    // Confirmed timer dates follow the timezone recorded with that log, not a later setting.
    allocations(log)
      .filter((a) => a.date >= start && a.date <= end)
      .map((a) => ({ ...a, log })),
  );
  const rows = tickets.map((ticket) => {
    const period = entries
      .filter((e) => e.log.ticket === ticket.id)
      .reduce((s, e) => s + e.minutes, 0);
    const lifetime = logs.filter((l) => l.ticket === ticket.id).reduce((s, l) => s + l.minutes, 0);
    return {
      ticket,
      period,
      lifetime,
      remaining:
        ticket.estimate_minutes === undefined
          ? undefined
          : Math.max(0, ticket.estimate_minutes - lifetime),
    };
  });
  const leaves = rows.filter(
    (r) =>
      !r.ticket.archived &&
      r.ticket.type !== 'epic' &&
      !data.tickets.some((t) => !t.archived && t.parent === r.ticket.id),
  );
  const estimated = leaves.filter((r) => r.ticket.estimate_minutes !== undefined);
  return {
    rows,
    entries,
    total: entries.reduce((s, e) => s + e.minutes, 0),
    done: leaves.filter((r) => r.ticket.status === 'done').length,
    count: leaves.length,
    estimated: estimated.length,
    planned: estimated.reduce((s, r) => s + (r.ticket.estimate_minutes ?? 0), 0),
    remaining: estimated.reduce((s, r) => s + (r.remaining ?? 0), 0),
  };
}
export function timeTicket(t: Ticket, archived: boolean): TimeTicket {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    type: t.type,
    labels: t.labels,
    archived,
    ...(t.epic ? { epic: t.epic } : {}),
    ...(t.parent ? { parent: t.parent } : {}),
    ...(t.sprint ? { sprint: t.sprint } : {}),
    ...(t.estimate_minutes !== undefined ? { estimate_minutes: t.estimate_minutes } : {}),
  };
}
