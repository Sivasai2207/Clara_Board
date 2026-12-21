import { describe, expect, it } from 'vitest';
import { fixedEnv } from '../../library/env.js';
import { ticketArchive, ticketUpdate } from '../../library/ops/tickets.js';
import {
  timeReport,
  timerDiscard,
  timerFinalize,
  timerResume,
  timerStart,
  timerStop,
  timeSettings,
  worklogAdd,
  worklogDelete,
  worklogEdit,
} from '../../library/ops/time.js';
import { ticketMove } from '../../library/ops/workflow.js';
import {
  allocations,
  duration,
  foldTime,
  localDate,
  summarize,
  validDate,
  type Worklog,
} from '../../library/time/model.js';
import { AGENT, OTHER_PERSON, PERSON, testBoard } from '../helpers/board.js';

const setup = () =>
  testBoard(
    { key: 'STUDY', name: 'AI Engineer Roadmap' },
    { env: fixedEnv({ start: '2026-12-21T15:00:00Z', stepMs: 0 }) },
  );
const req = (i: number) => `request-${i}`;
describe('native time tracking', () => {
  it('duration parsing and calendar date validation', async () => {
    expect(duration('2h 30m')).toBe(150);
    expect(duration('15')).toBe(15);
    expect(duration('blah')).toBeUndefined();
    const b = setup(),
      id = await b.create('Task');
    expect(
      (
        await b.refuse(worklogAdd, PERSON, {
          ticket: id,
          date: '2026-02-30',
          minutes: 2,
          request_id: req(1),
        })
      ).code,
    ).toBe('INVALID_INPUT');
    expect(
      (
        await b.refuse(worklogAdd, PERSON, {
          ticket: id,
          date: '2026-12-22',
          minutes: 2,
          request_id: req(2),
        })
      ).code,
    ).toBe('INVALID_INPUT');
  });
  it('matches December, previous month, weekly rows and edit/delete', async () => {
    const b = setup(),
      epic = await b.create('Python Foundations', { type: 'epic' });
    const a = await b.create('Build a CLI journal', { epic, estimate_minutes: 120 }),
      c = await b.create('Practice pytest assertions', { epic, estimate_minutes: 180 }),
      d = await b.create('Build FastAPI health endpoint', { epic, estimate_minutes: 60 });
    await b.run(ticketMove, PERSON, { id: a, to: 'done' });
    await b.run(ticketMove, PERSON, { id: c, to: 'in_progress' });
    await b.run(ticketMove, PERSON, { id: d, to: 'done' });
    const seed = [
      [a, '2026-12-06', 35],
      [a, '2026-12-08', 50],
      [c, '2026-11-28', 55],
      [c, '2026-12-09', 45],
      [c, '2026-12-11', 30],
      [d, '2026-12-13', 20],
    ] as const;
    for (const [i, [ticket, date, minutes]] of seed.entries())
      await b.run(worklogAdd, PERSON, { ticket, date, minutes, request_id: req(i) });
    let state = (await b.run(timeReport, PERSON)).value;
    const r = summarize(state, '2026-12-01', '2026-12-31');
    expect([r.total, r.done, r.count, r.planned, r.remaining]).toEqual([180, 2, 3, 360, 125]);
    expect(summarize(state, '2026-11-01', '2026-11-30').total).toBe(55);
    expect(summarize(state, '2026-12-01', '2026-12-06').total).toBe(35);
    const week = summarize(state, '2026-12-07', '2026-12-13');
    expect(week.total).toBe(145);
    expect(week.rows.filter((x) => x.period).map((x) => x.period)).toEqual([50, 75, 20]);
    state = (
      await b.run(worklogAdd, PERSON, {
        ticket: c,
        date: '2026-12-21',
        minutes: 25,
        request_id: req(7),
      })
    ).value;
    let l = state.logs.find((x) => x.minutes === 25);
    if (!l) throw Error('Missing added log');
    expect(summarize(state, '2026-12-01', '2026-12-31').total).toBe(205);
    await b.run(worklogAdd, PERSON, {
      ticket: c,
      date: '2026-12-21',
      minutes: 25,
      request_id: req(7),
    });
    expect((await b.run(timeReport, PERSON)).value.logs.length).toBe(7);
    expect(
      (
        await b.refuse(worklogEdit, OTHER_PERSON, {
          id: l.id,
          revision: l.revision,
          date: l.date,
          minutes: 30,
          request_id: req(8),
        })
      ).code,
    ).toBe('NO_ACCESS');
    state = (
      await b.run(worklogEdit, PERSON, {
        id: l.id,
        revision: l.revision,
        date: l.date,
        minutes: 30,
        request_id: req(8),
      })
    ).value;
    expect(summarize(state, '2026-12-01', '2026-12-31').total).toBe(210);
    expect(
      (
        await b.refuse(worklogDelete, PERSON, {
          id: l.id,
          revision: l.revision,
          request_id: req(9),
        })
      ).code,
    ).toBe('STALE_EDIT');
    const lid = l.id;
    l = state.logs.find((x) => x.id === lid);
    if (!l) throw Error('Missing edited log');
    state = (
      await b.run(worklogDelete, PERSON, { id: l.id, revision: l.revision, request_id: req(9) })
    ).value;
    expect(summarize(state, '2026-12-01', '2026-12-31').total).toBe(180);
    await b.run(ticketUpdate, PERSON, { id: c, estimate_minutes: null });
    expect((await b.ticket(c)).estimate_minutes).toBeUndefined();
  });
  it('enforces one timer per person, supports review/resume and makes finalize idempotent', async () => {
    const b = setup(),
      a = await b.create('A'),
      c = await b.create('B');
    const race = await Promise.allSettled([
      b.run(timerStart, PERSON, { ticket: a, request_id: req(1) }),
      b.run(timerStart, PERSON, { ticket: c, request_id: req(2) }),
    ]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    let state = (await b.run(timeReport, PERSON)).value;
    const timer = state.timer;
    if (!timer) throw Error('Missing timer');
    await b.run(timerStart, OTHER_PERSON, { ticket: c, request_id: req(3) });
    expect((await b.refuse(timerStart, AGENT, { ticket: a, request_id: req(4) })).code).toBe(
      'PERSON_ONLY',
    );
    b.env.advance(10 * 60000);
    state = (await b.run(timerStop, PERSON, { id: timer.id, request_id: req(5) })).value;
    expect(state.logs).toHaveLength(0);
    expect(state.timer?.stopped).toBeDefined();
    await b.run(timerResume, PERSON, { id: timer.id, request_id: req(6) });
    b.env.advance(5 * 60000);
    await b.run(timerStop, PERSON, { id: timer.id, request_id: req(7) });
    state = (await b.run(timerFinalize, PERSON, { id: timer.id, request_id: req(8) })).value;
    expect(state.logs[0]?.minutes).toBe(15);
    expect(state.timer).toBeUndefined();
    expect(
      (await b.run(timerFinalize, PERSON, { id: timer.id, request_id: req(9) })).value.logs,
    ).toHaveLength(1);
    const other = (await b.run(timeReport, OTHER_PERSON)).value.timer;
    if (!other) throw Error('Missing other timer');
    await b.run(timerDiscard, OTHER_PERSON, { id: other.id, confirm: true, request_id: req(10) });
  });
  it('allocates UTC intervals across midnight and DST without losing minutes', () => {
    const l: Worklog = {
      id: 'id',
      revision: 'revision',
      ticket: 'STUDY-2',
      actor: PERSON,
      date: '2026-03-07',
      minutes: 180,
      note: '',
      source: 'timer',
      timezone: 'America/New_York',
      intervals: [{ start: '2026-03-08T04:00:00Z', end: '2026-03-08T07:00:00Z' }],
    };
    expect(allocations(l)).toEqual([
      { date: '2026-03-07', minutes: 60 },
      { date: '2026-03-08', minutes: 120 },
    ]);
    expect(localDate('2026-11-01T04:30:00Z', 'America/New_York')).toBe('2026-11-01');
  });
  it('handles archived and nested tasks, empty windows, leap days and missing estimates', async () => {
    const b = setup();
    const epic = await b.create('Epic', { type: 'epic' });
    const parent = await b.create('Parent', { epic, estimate_minutes: 120 });
    const leaf = await b.create('Leaf', { parent, estimate_minutes: 60 });
    const old = await b.create('Old', { epic, estimate_minutes: 60 });
    const none = await b.create('Unestimated');
    await b.run(worklogAdd, PERSON, {
      ticket: parent,
      date: '2026-12-01',
      minutes: 20,
      request_id: req(30),
    });
    await b.run(worklogAdd, PERSON, {
      ticket: leaf,
      date: '2026-12-01',
      minutes: 80,
      request_id: req(31),
    });
    await b.run(worklogAdd, PERSON, {
      ticket: old,
      date: '2026-12-01',
      minutes: 10,
      request_id: req(32),
    });
    await b.run(ticketMove, PERSON, { id: leaf, to: 'done' });
    await b.run(ticketArchive, PERSON, { id: old });
    const data = (await b.run(timeReport, PERSON)).value;
    const report = summarize(data, '2026-12-01', '2026-12-31');
    expect([
      report.total,
      report.count,
      report.done,
      report.estimated,
      report.planned,
      report.remaining,
    ]).toEqual([110, 2, 1, 1, 60, 0]);
    expect(report.rows.find((r) => r.ticket.id === none)?.remaining).toBeUndefined();
    expect(summarize(data, '2026-01-01', '2026-01-31').total).toBe(0);
    expect(summarize(data, '2026-12-01', '2026-12-31', []).count).toBe(0);
    expect(validDate('2024-02-29')).toBe(true);
    expect(validDate('2026-02-29')).toBe(false);
    const events = await b.events();
    expect(foldTime([...events, ...events]).logs).toHaveLength(3);
  });
  it('keeps stopped timer pending until review and confirms long sessions', async () => {
    const b = setup();
    const id = await b.create('Long study');
    const timer = (await b.run(timerStart, PERSON, { ticket: id, request_id: req(40) })).value
      .timer;
    if (!timer) throw Error('Missing timer');
    b.env.advance(25 * 3600000);
    await b.run(timerStop, PERSON, { id: timer.id, request_id: req(41) });
    expect(
      (await b.refuse(timerFinalize, PERSON, { id: timer.id, request_id: req(42) })).code,
    ).toBe('CONFIRM_NEEDED');
    const result = (
      await b.run(timerFinalize, PERSON, { id: timer.id, request_id: req(42), confirm_long: true })
    ).value;
    expect(result.logs[0]?.minutes).toBe(1500);
    expect(result.logs.flatMap((l) => allocations(l)).reduce((sum, x) => sum + x.minutes, 0)).toBe(
      1500,
    );
  });
  it('settings default unset, validate timezone and persist target', async () => {
    const b = setup();
    expect((await b.run(timeReport, PERSON)).value.target).toBeUndefined();
    expect(
      (
        await b.refuse(timeSettings, PERSON, {
          timezone: 'No/Zone',
          target: 900,
          request_id: req(1),
        })
      ).code,
    ).toBe('INVALID_INPUT');
    expect(
      (
        await b.run(timeSettings, PERSON, {
          timezone: 'Asia/Kolkata',
          target: 900,
          request_id: req(2),
        })
      ).value.target,
    ).toBe(900);
  });
});
