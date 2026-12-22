import { z } from 'zod';
import { fail } from '../errors.js';
import {
  elapsed,
  foldTime,
  localDate,
  type TimeData,
  type Timer,
  type TimeState,
  timeTicket,
  validDate,
  type Worklog,
} from '../time/model.js';
import { defineOperation } from './define.js';
import type { Transaction } from './tx.js';

const readDoors = ['cli', 'rest', 'sdk', 'mcp'] as const;
const writeDoors = ['cli', 'rest', 'sdk'] as const;
const request = z.string().min(8).max(128);
const id = z.string().min(1).max(256);
const minutes = z.number().int().min(1).max(1440);
const date = z.string().refine(validDate, 'Use a real YYYY-MM-DD date');
const note = z.string().max(1000).default('');
const correctionReason = z.string().trim().min(1).max(500).optional();
const interval = z.object({ start: z.string(), end: z.string() });
const timerSchema = z.object({
  id: z.string(),
  ticket: z.string(),
  actor: z.string(),
  start: z.string(),
  timezone: z.string(),
  intervals: z.array(interval),
  stopped: z.string().optional(),
});
const logSchema = z.object({
  id: z.string(),
  revision: z.string(),
  ticket: z.string(),
  actor: z.string(),
  date: z.string(),
  minutes: z.number(),
  note: z.string(),
  source: z.enum(['manual', 'timer']),
  timezone: z.string(),
  team_id: z.string().nullable().optional(),
  timer_id: z.string().optional(),
  intervals: z.array(interval).optional(),
});
const dataSchema = z.object({
  logs: z.array(logSchema),
  timer: timerSchema.optional(),
  timezone: z.string(),
  target: z.number().optional(),
  today: z.string(),
  tickets: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.string(),
      type: z.string(),
      labels: z.array(z.string()),
      archived: z.boolean(),
      epic: z.string().optional(),
      parent: z.string().optional(),
      sprint: z.string().optional(),
      estimate_minutes: z.number().optional(),
    }),
  ),
});
async function data(tx: Transaction): Promise<TimeData> {
  const s = foldTime(await tx.allEvents());
  const timer = s.timers.find((t) => t.actor === tx.actor);
  return {
    logs: s.logs,
    timezone: s.timezone,
    today: localDate(tx.now, s.timezone),
    tickets: [...tx.liveTickets().values()]
      .map((t) => timeTicket(t, false))
      .concat([...tx.archivedTickets().values()].map((t) => timeTicket(t, true))),
    ...(timer ? { timer } : {}),
    ...(s.target !== undefined ? { target: s.target } : {}),
  };
}
const reject = (message: string) => {
  throw fail('INVALID_INPUT', message, 'Refresh and check the time entry.');
};
function checkDate(d: string, tx: Transaction, tz: string) {
  if (d > localDate(tx.now, tz)) reject('Study date cannot be in the future.');
}
function ownLog(tx: Transaction, l: Worklog): boolean {
  return l.actor === tx.actor || tx.ownsReportingActor?.(l.actor) === true;
}
function owner(
  tx: Transaction,
  l: Worklog | undefined,
  revision: string,
  reason?: string,
): Worklog {
  if (!l) throw fail('NOT_FOUND', 'Work log not found.', 'Reload the work logs.');
  if (!ownLog(tx, l)) {
    if (!tx.correctReportingTime)
      throw fail('NO_ACCESS', 'Only the author can change this log.', 'Ask the author.');
    if (!reason)
      throw fail(
        'INVALID_INPUT',
        'A reason is required to correct another person’s worklog.',
        'Explain the correction and retry.',
      );
  }
  if (l.revision !== revision)
    throw fail('STALE_EDIT', 'Work log changed.', 'Reload and review the latest revision.');
  return l;
}
function correction(tx: Transaction, l: Worklog, reason?: string) {
  return ownLog(tx, l) ? {} : { corrected_actor: l.actor, correction_reason: reason };
}
/** Hash parsed, normalized input with the operation name. Legacy receipts without a hash
 * remain idempotent; new receipts cannot acknowledge a different request's mutation. */
async function timeRequest(
  s: TimeState,
  tx: Transaction,
  operation: string,
  input: { request_id: string },
) {
  const request_fingerprint = Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify([operation, input])),
      ),
    ),
  )
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
  const key = `${tx.actor}:${input.request_id}`;
  const old = s.requestFingerprints.get(key);
  if (old !== undefined && old !== request_fingerprint)
    throw fail(
      'CONFLICT',
      'This request id was already used for different time details.',
      'Refresh the work log before reusing this action.',
    );
  return {
    duplicate: s.requests.has(key),
    fields: { request_id: input.request_id, request_fingerprint },
  };
}
const base = {
  callers: ['person'] as const,
  doors: writeDoors,
  readOnly: false,
  undoable: false,
  output: dataSchema,
};
export const timeReport = defineOperation({
  name: 'time.report',
  title: 'Read study time',
  description: 'Read confirmed logs, current ticket scope, settings and own running timer.',
  input: z.strictObject({}),
  output: dataSchema,
  callers: ['person', 'agent'],
  doors: readDoors,
  readOnly: true,
  run: data,
});
export const worklogList = defineOperation({
  ...timeReport,
  name: 'worklog.list',
  doors: ['cli', 'rest', 'sdk'],
  title: 'List work logs',
});
export const timerStatus = defineOperation({
  ...timeReport,
  name: 'timer.status',
  doors: ['cli', 'rest', 'sdk'],
  title: 'Read timer',
});
export const worklogAdd = defineOperation({
  ...base,
  name: 'worklog.add',
  title: 'Log study time',
  description:
    'Add a human-confirmed manual session against an existing ticket, with date, duration and optional note.',
  input: z.strictObject({ ticket: id, date, minutes, note, request_id: request }),
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'worklog.add', i);
    if (receipt.duplicate) return data(tx);
    const ticket = tx.anyTicket(i.ticket).id;
    checkDate(i.date, tx, s.timezone);
    const log: Worklog = {
      id: `${tx.actor}:${i.request_id}`,
      revision: '',
      ticket,
      actor: tx.actor,
      date: i.date,
      minutes: i.minutes,
      note: i.note,
      source: 'manual',
      timezone: s.timezone,
      ...(tx.resolveReportingTeam ? { team_id: tx.resolveReportingTeam(tx.actor, i.date) } : {}),
    };
    tx.emit('worklog_added', { ticket, data: { log, ...receipt.fields } });
    return data(tx);
  },
});
export const worklogEdit = defineOperation({
  ...base,
  name: 'worklog.edit',
  title: 'Edit work log',
  description:
    'Change a log using its current revision, preserving its original author. In hosted organization mode, an authorized admin needs a correction reason for other authors.',
  input: z.strictObject({
    id,
    revision: id,
    date,
    minutes,
    note,
    request_id: request,
    reason: correctionReason,
  }),
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'worklog.edit', i);
    if (receipt.duplicate) return data(tx);
    const old = owner(
      tx,
      s.logs.find((l) => l.id === i.id),
      i.revision,
      i.reason,
    );
    checkDate(i.date, tx, s.timezone);
    const { intervals, ...rest } = old;
    const log = {
      ...rest,
      date: i.date,
      minutes: i.minutes,
      note: ownLog(tx, old) ? i.note : old.note,
      ...(i.date === old.date && intervals ? { intervals } : {}),
      ...(tx.resolveReportingTeam && i.date !== old.date
        ? { team_id: tx.resolveReportingTeam(old.actor, i.date) }
        : {}),
    };
    tx.emit('worklog_edited', {
      ticket: old.ticket,
      data: { log, ...receipt.fields, ...correction(tx, old, i.reason) },
    });
    return data(tx);
  },
});
export const worklogDelete = defineOperation({
  ...base,
  name: 'worklog.delete',
  title: 'Delete work log',
  description:
    'Tombstone your work log using its current revision, leaving history intact. In hosted organization mode, an authorized admin needs a correction reason for other authors.',
  input: z.strictObject({ id, revision: id, request_id: request, reason: correctionReason }),
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'worklog.delete', i);
    if (receipt.duplicate) return data(tx);
    const old = owner(
      tx,
      s.logs.find((l) => l.id === i.id),
      i.revision,
      i.reason,
    );
    tx.emit('worklog_deleted', {
      ticket: old.ticket,
      data: { log_id: i.id, ...receipt.fields, ...correction(tx, old, i.reason) },
    });
    return data(tx);
  },
});
export const timerStart = defineOperation({
  ...base,
  name: 'timer.start',
  title: 'Start timer',
  description:
    'Persist one active timer per person against an existing ticket, using the server clock.',
  input: z.strictObject({ ticket: id, request_id: request }),
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'timer.start', i);
    if (receipt.duplicate) return data(tx);
    if (s.timers.some((t) => t.actor === tx.actor))
      throw fail(
        'ALREADY_EXISTS',
        'You already have a timer.',
        'Stop and review or discard the existing timer first.',
      );
    const ticket = tx.anyTicket(i.ticket).id;
    const timer: Timer = {
      id: `${tx.actor}:${i.request_id}`,
      ticket,
      actor: tx.actor,
      start: tx.ts,
      timezone: s.timezone,
      intervals: [],
    };
    tx.emit('timer_started', { ticket, data: { timer, ...receipt.fields } });
    return data(tx);
  },
});
function getTimer(tx: Transaction, timers: Timer[], id: string): Timer {
  const t = timers.find((t) => t.actor === tx.actor && t.id === id);
  if (!t) throw fail('NOT_FOUND', 'Timer not found.', 'Refresh the timer.');
  return t;
}
const timerInput = z.strictObject({ id, request_id: request });
export const timerStop = defineOperation({
  ...base,
  name: 'timer.stop',
  title: 'Stop timer',
  description:
    'Snapshot elapsed time for explicit review without counting it as confirmed work until the person saves.',
  input: timerInput,
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'timer.stop', i);
    if (receipt.duplicate) return data(tx);
    const t = getTimer(tx, s.timers, i.id);
    if (t.stopped) return data(tx);
    const timer = {
      ...t,
      stopped: tx.ts,
      intervals: [...t.intervals, { start: t.start, end: tx.ts }],
    };
    tx.emit('timer_stopped', { ticket: t.ticket, data: { timer, ...receipt.fields } });
    return data(tx);
  },
});
export const timerResume = defineOperation({
  ...base,
  name: 'timer.resume',
  title: 'Resume timer',
  description: 'Resume a stopped timer while preserving prior intervals.',
  input: timerInput,
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'timer.resume', i);
    if (receipt.duplicate) return data(tx);
    const t = getTimer(tx, s.timers, i.id);
    if (!t.stopped) return data(tx);
    const { stopped, ...old } = t;
    tx.emit('timer_resumed', {
      ticket: t.ticket,
      data: { timer: { ...old, start: tx.ts }, ...receipt.fields },
    });
    return data(tx);
  },
});
export const timerDiscard = defineOperation({
  ...base,
  name: 'timer.discard',
  title: 'Discard timer',
  description:
    'Discard a timer after explicit confirmation without adding any logged time to the board.',
  input: timerInput.extend({ confirm: z.boolean().default(false) }),
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'timer.discard', i);
    if (receipt.duplicate) return data(tx);
    const t = getTimer(tx, s.timers, i.id);
    if (!i.confirm)
      throw fail('CONFIRM_NEEDED', 'Discarding a timer needs confirmation.', 'Confirm and retry.');
    tx.emit('timer_discarded', { ticket: t.ticket, data: { ...receipt.fields } });
    return data(tx);
  },
});
export const timerFinalize = defineOperation({
  ...base,
  name: 'timer.finalize',
  title: 'Confirm timer',
  description:
    'Save a reviewed stopped timer exactly once as a confirmed human session, after optional duration adjustment.',
  input: timerInput.extend({
    minutes: z.number().int().min(1).max(1000000).optional(),
    note,
    confirm_long: z.boolean().default(false),
  }),
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'timer.finalize', i);
    if (receipt.duplicate) return data(tx);
    if (s.logs.some((l) => l.timer_id === i.id && l.actor === tx.actor)) return data(tx);
    const t = getTimer(tx, s.timers, i.id);
    if (!t.stopped) reject('Stop the timer before saving.');
    const ms = elapsed(t, tx.ts);
    const min = i.minutes ?? (ms > 0 ? Math.max(1, Math.round(ms / 60000)) : 0);
    if (min < 1) reject('Enter at least one minute.');
    if ((ms > 86400000 || min > 1440) && !i.confirm_long)
      throw fail(
        'CONFIRM_NEEDED',
        'Long timer needs confirmation.',
        'Confirm the duration and retry.',
      );
    const workDate = localDate(t.intervals[0]?.start ?? t.start, t.timezone);
    const log: Worklog = {
      id: t.id,
      revision: '',
      ticket: t.ticket,
      actor: tx.actor,
      date: workDate,
      minutes: min,
      note: i.note,
      source: 'timer',
      timezone: t.timezone,
      timer_id: t.id,
      intervals: t.intervals,
      ...(tx.resolveReportingTeam ? { team_id: tx.resolveReportingTeam(tx.actor, workDate) } : {}),
    };
    tx.emit('worklog_added', { ticket: t.ticket, data: { log, ...receipt.fields } });
    return data(tx);
  },
});
export const timeSettings = defineOperation({
  ...base,
  name: 'time.settings',
  title: 'Change time tracking settings',
  description: 'Configure the board timezone and optional weekly goal.',
  input: z.strictObject({
    timezone: z.string().refine((t) => {
      try {
        localDate(new Date(), t);
        return true;
      } catch {
        return false;
      }
    }),
    target: z.number().int().min(1).max(10080).nullable(),
    request_id: request,
  }),
  async run(tx, i) {
    const s = foldTime(await tx.allEvents());
    const receipt = await timeRequest(s, tx, 'time.settings', i);
    if (receipt.duplicate) return data(tx);
    tx.emit('time_settings_changed', {
      data: { timezone: i.timezone, target: i.target, ...receipt.fields },
    });
    return data(tx);
  },
});
export const TIME_OPERATIONS = [
  timeReport,
  worklogList,
  timerStatus,
  worklogAdd,
  worklogEdit,
  worklogDelete,
  timerStart,
  timerStop,
  timerResume,
  timerDiscard,
  timerFinalize,
  timeSettings,
] as const;
