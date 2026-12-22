import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { fixedEnv } from '../../library/env.js';
import { fail, isClaraError } from '../../library/errors.js';
import { activityList } from '../../library/ops/activity.js';
import {
  timeReport,
  timerFinalize,
  timerStart,
  timerStop,
  timeSettings,
  worklogAdd,
  worklogDelete,
  worklogEdit,
} from '../../library/ops/time.js';
import { ticketComment } from '../../library/ops/workflow.js';
import { activeUser } from '../../library/organization/authz.js';
import {
  aggregateEffort,
  csvCell,
  type EffortBoard,
  type EffortFilters,
  type EffortValue,
  effortCsv,
  LEGACY,
  parseEffortFilters,
  primaryTeamForDate,
  UNASSIGNED,
} from '../../library/organization/effort.js';
import { OrgStore } from '../../library/organization/store.js';
import {
  actorId,
  MANIFEST,
  type OrgManifest,
  type OrgProject,
  type OrgSnapshot,
  type OrgUser,
} from '../../library/organization/types.js';
import { memoryStorage } from '../../library/storage/memory.js';
import type { Storage } from '../../library/storage/types.js';
import { CATALOG, projectRoot } from '../../library/storage/workspace.js';
import { dayAdd, summarize, type TimeTicket, type Worklog } from '../../library/time/model.js';
import { statusOf } from '../../server/http.js';
import { registerEffortRoutes } from '../../server/organization-effort.js';
import { testBoard } from '../helpers/board.js';

const stamp = '2026-10-01T00:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = new Date('2026-12-21T15:00:00Z');
const user = (n: number, name: string, role: OrgUser['role'] = 'USER'): OrgUser => ({
  id: uuid(n),
  githubId: String(n),
  login: name.toLowerCase(),
  name,
  role,
  status: 'ACTIVE',
  authVersion: 0,
  createdAt: stamp,
});
const owner = user(1, 'Owner', 'OWNER'),
  alice = user(2, 'Alice'),
  bob = user(3, 'Bob'),
  mgr = user(4, 'Manager'),
  solo = user(5, 'Solo'),
  outsider = user(6, 'Outsider');
const w1 = uuid(101),
  w2 = uuid(102),
  t1 = uuid(201),
  t2 = uuid(202);
const project = (n: number, name: string, key: string, wid: string): OrgProject => ({
  id: uuid(n),
  name,
  key,
  slug: name.toLowerCase(),
  workspaceId: wid,
  archived: false,
  createdAt: stamp,
  revision: 1,
});
const p1 = project(301, 'Learning', 'LEARN', w1),
  p2 = project(302, 'Personal', 'PERSONAL', w2);
const manifest = (): OrgManifest => ({
  version: 3,
  id: uuid(99),
  name: 'Fake organization',
  timezone: 'America/New_York',
  ownerId: owner.id,
  createdAt: stamp,
  users: [owner, alice, bob, mgr, solo, outsider],
  workspaces: [
    {
      id: w1,
      name: 'Learning workspace',
      slug: 'learning',
      description: '',
      archived: false,
      createdAt: stamp,
      createdBy: owner.id,
    },
    {
      id: w2,
      name: 'Personal workspace',
      slug: 'personal',
      description: '',
      archived: false,
      createdAt: stamp,
      createdBy: owner.id,
    },
  ],
  projectWorkspaces: { [p1.id]: w1, [p2.id]: w2 },
  grants: [
    {
      scope: 'project',
      scopeId: p1.id,
      userId: alice.id,
      role: 'MEMBER',
      createdAt: stamp,
      grantedBy: owner.id,
    },
    {
      scope: 'project',
      scopeId: p1.id,
      userId: bob.id,
      role: 'MEMBER',
      createdAt: stamp,
      grantedBy: owner.id,
    },
    {
      scope: 'workspace',
      scopeId: w1,
      userId: mgr.id,
      role: 'MANAGER',
      createdAt: stamp,
      grantedBy: owner.id,
    },
    {
      scope: 'workspace',
      scopeId: w2,
      userId: solo.id,
      role: 'MEMBER',
      createdAt: stamp,
      grantedBy: owner.id,
    },
  ],
  teams: [
    { id: t1, name: 'Team A', description: '', archived: false, createdAt: stamp },
    { id: t2, name: 'Team B', description: '', archived: false, createdAt: stamp },
  ],
  memberships: [
    { teamId: t1, userId: alice.id, from: '2026-01-01', primary: true },
    { teamId: t2, userId: bob.id, from: '2026-01-01', primary: true },
    { teamId: t2, userId: alice.id, from: '2026-01-01', primary: false },
  ],
  credentials: [],
  receipts: {},
});
const filters = (over: Partial<EffortFilters> = {}): EffortFilters => ({
  start: '2026-10-01',
  end: '2026-10-31',
  groupBy: 'team',
  pageSize: 50,
  rowOffset: 0,
  itemOffset: 0,
  ...over,
});
const worklog = (
  u: OrgUser | string,
  ticket: string,
  minutes = 30,
  date = '2026-10-07',
  extra: Partial<Worklog> = {},
): Worklog => {
  const a = typeof u === 'string' ? u : actorId(u);
  return {
    id: `${a}-${ticket}-${date}`,
    revision: 'rev',
    ticket,
    minutes,
    date,
    actor: a,
    note: 'sensitive note',
    source: 'manual',
    timezone: 'America/New_York',
    ...extra,
  };
};
const ticket = (id: string, over: Partial<TimeTicket> = {}): TimeTicket => ({
  id,
  title: `Ticket ${id}`,
  type: 'task',
  status: 'done',
  labels: [],
  archived: false,
  ...over,
});
const board = (
  p: OrgProject,
  logs: Worklog[],
  tickets = logs.map((l) => ticket(l.ticket)),
): EffortBoard => ({ project: p, logs, tickets, timezone: 'America/New_York' });
const report = (m: OrgManifest, boards: EffortBoard[], f = filters(), ownUser?: OrgUser) =>
  aggregateEffort(m, boards, f, {
    roster: m.users,
    workspaces: m.workspaces,
    ...(ownUser ? { ownUser } : {}),
  });
const req = (n: number) => `effort-request-${n}`;

describe('Organization effort aggregation', () => {
  it('reconciles 22 October weekdays, 132h, 72h/60h, calendar/weekly/CSV with exact integer minutes', () => {
    const m = manifest(),
      logs: Worklog[] = [];
    for (let d = '2026-10-01'; d <= '2026-10-31'; d = dayAdd(d, 1)) {
      const weekday = new Date(`${d}T00:00Z`).getUTCDay();
      if (weekday !== 0 && weekday !== 6)
        logs.push(worklog(logs.length < 12 ? alice : bob, `LEARN-${logs.length + 1}`, 360, d));
    }
    expect(logs).toHaveLength(22);
    const { value, allocations } = report(m, [board(p1, logs)]);
    expect([
      value.totalMinutes,
      value.distinctItems,
      value.peopleCount,
      value.completedItems,
    ]).toEqual([7920, 22, 2, 22]);
    expect(value.teams.find((x) => x.id === t1)?.minutes).toBe(4320);
    expect(value.teams.find((x) => x.id === t2)?.minutes).toBe(3600);
    expect(value.days.reduce((sum, x) => sum + x.minutes, 0)).toBe(7920);
    expect(value.weeks.map((x) => x.minutes)).toEqual([720, 1800, 1800, 1800, 1800]);
    expect(value.items.reduce((sum, x) => sum + x.minutes, 0)).toBe(7920);
    expect(effortCsv(allocations)).not.toContain('sensitive note');
    expect(effortCsv(allocations).split('\r\n').filter(Boolean)).toHaveLength(23);
    expect(report(m, [board(p1, logs)], filters({ teamId: t1 })).value.totalMinutes).toBe(4320);
    expect(report(m, [board(p1, logs)], filters({ personId: bob.id })).value.totalMinutes).toBe(
      3600,
    );
    expect(
      report(m, [board(p1, logs)], filters({ rowOffset: 0, itemOffset: 10, pageSize: 5 })).value
        .nextItemOffset,
    ).toBe(15);
  });
  it('counts shared work items once, and identically named cross-project ticket IDs separately', () => {
    const m = manifest(),
      b1 = board(p1, [worklog(alice, 'SAME-1'), worklog(bob, 'SAME-1')], [ticket('SAME-1')]);
    expect(report(m, [b1]).value).toMatchObject({
      totalMinutes: 60,
      distinctItems: 1,
      peopleCount: 2,
      completedItems: 1,
    });
    const b2 = board(p2, [worklog(alice, 'SAME-1')], [ticket('SAME-1', { status: 'todo' })]);
    expect(report(m, [b1, b2]).value).toMatchObject({
      totalMinutes: 90,
      distinctItems: 2,
      peopleCount: 2,
      completedItems: 1,
    });
    expect(report(m, [b1, b2], filters({ status: 'done' })).value.distinctItems).toBe(1);
  });
  it('uses stable GitHub id independent of renamed login; secondary team never duplicates', () => {
    const m = manifest(),
      a = m.users.find((u) => u.id === alice.id);
    if (!a) throw Error('missing');
    a.login = 'renamed';
    const { value } = report(m, [board(p1, [worklog(alice, 'LEARN-1')])]);
    expect(value.teams.find((x) => x.id === t1)?.minutes).toBe(30);
    expect(value.teams.find((x) => x.id === t2)?.minutes).toBe(0);
    expect(value.people.find((x) => x.id === alice.id)?.minutes).toBe(30);
  });
  it('attributes unstamped worklogs up to but not including the first inactive calendar date', () => {
    const m = manifest();
    const membership = m.memberships.find((x) => x.userId === alice.id && x.primary);
    if (!membership) throw Error('missing membership');
    membership.to = '2026-10-02';
    const logs = [
      worklog(alice, 'LEARN-1', 40, '2026-10-01'),
      worklog(alice, 'LEARN-2', 20, '2026-10-02'),
    ];
    expect(report(m, [board(p1, logs)], filters({ teamId: t1 })).value.totalMinutes).toBe(40);
    expect(report(m, [board(p1, logs)], filters({ teamId: UNASSIGNED })).value.totalMinutes).toBe(
      20,
    );
  });
  it('preserves frozen reporting teams and explicit null despite current primary-team changes', () => {
    const m = manifest();
    m.memberships = m.memberships.filter((t) => t.userId !== alice.id);
    m.memberships.push({ teamId: t2, userId: alice.id, from: '2026-09-01', primary: true });
    const { value } = report(m, [
      board(p1, [
        worklog(alice, 'LEARN-1', 30, '2026-10-07', { team_id: t1 }),
        worklog(alice, 'LEARN-2', 15, '2026-10-07', { team_id: null }),
        worklog(alice, 'LEARN-3', 10),
      ]),
    ]);
    expect(value.teams.find((x) => x.id === t1)?.minutes).toBe(30);
    expect(value.teams.find((x) => x.id === t2)?.minutes).toBe(10);
    expect(value.teams.find((x) => x.id === UNASSIGNED)?.minutes).toBe(15);
  });
  it('explicitly attributes legacy actors only when an audited mapping is present', () => {
    const m = manifest();
    const logs = [
      worklog('alice', 'LEARN-1'),
      worklog('old-siva', 'LEARN-2'),
      worklog('agent:test', 'LEARN-3'),
    ];
    let val = report(m, [board(p1, logs)]).value;
    expect(val).toMatchObject({ legacyMinutes: 90, peopleCount: 0, totalMinutes: 90 });
    const o = m.users.find((x) => x.id === owner.id);
    if (!o) throw Error('missing');
    o.legacyActor = 'old-siva';
    val = report(m, [board(p1, logs)]).value;
    expect(val).toMatchObject({ legacyMinutes: 60, peopleCount: 1, totalMinutes: 90 });
    expect(val.people.find((x) => x.id === LEGACY)?.minutes).toBe(60);
    expect(val.people.find((x) => x.id === owner.id)?.minutes).toBe(30);
  });
  it('splits a timer over local midnight and DST without changing stored manual dates', () => {
    const m = manifest();
    const log = worklog(alice, 'LEARN-1', 180, '2026-10-31', {
      source: 'timer',
      intervals: [{ start: '2026-11-01T03:30:00Z', end: '2026-11-01T06:30:00Z' }],
    });
    const b = board(p1, [
      log,
      worklog(bob, 'LEARN-2', 15, '2026-10-31', { timezone: 'Asia/Kolkata' }),
    ]);
    expect(report(m, [b]).value.totalMinutes).toBe(45);
    expect(
      report(m, [b], filters({ start: '2026-11-01', end: '2026-11-30' })).value.totalMinutes,
    ).toBe(150);
    expect(
      report(m, [b], filters({ start: '2026-10-31', end: '2026-11-01' })).value.totalMinutes,
    ).toBe(195);
  });
  it('returns own data only and never coworker identity, ticket item or private note', () => {
    const m = manifest(),
      b = board(p1, [worklog(alice, 'LEARN-1'), worklog(bob, 'LEARN-2', 456)]);
    const value = report(m, [b], filters(), alice).value;
    expect(value).toMatchObject({
      ownOnly: true,
      totalMinutes: 30,
      distinctItems: 1,
      peopleCount: 1,
    });
    const json = JSON.stringify(value);
    for (const secret of ['Bob', bob.id, 'LEARN-2', 'sensitive note', '456'])
      expect(json).not.toContain(secret);
  });
  it('fails closed for unsafe invalid worklogs and overlapping team memberships', () => {
    const m = manifest();
    expect(() => report(m, [board(p1, [worklog(alice, 'LEARN-1', -1)])])).toThrow(/incomplete/);
    m.memberships.push({ teamId: t2, userId: alice.id, from: '2026-10-01', primary: true });
    expect(() => primaryTeamForDate(m, actorId(alice), '2026-10-07')).toThrow(/inconsistent/);
  });
  it('honors effective date boundaries and date/month/filter validation', () => {
    const m = manifest();
    m.memberships = m.memberships.filter((x) => x.userId !== alice.id);
    m.memberships.push(
      { teamId: t1, userId: alice.id, from: '2026-01-01', to: '2026-10-15', primary: true },
      { teamId: t2, userId: alice.id, from: '2026-10-15', primary: true },
    );
    expect(primaryTeamForDate(m, actorId(alice), '2026-10-14')).toBe(t1);
    expect(primaryTeamForDate(m, actorId(alice), '2026-10-15')).toBe(t2);
    const parse = (q: string) =>
      parseEffortFilters(new URL(`https://local.invalid/?${q}`), now, 'UTC');
    expect(parse('month=2024-02')).toMatchObject({ start: '2024-02-01', end: '2024-02-29' });
    for (const q of [
      'month=2026-13',
      'start=2026-02-30',
      'start=2026-07-01&end=2026-01-01',
      'start=2020-01-01&end=2026-12-31',
      'groupBy=bad',
      'limit=1000',
      'teamId=a&teamId=b',
      'unexpected=1',
    ])
      expect(() => parse(q)).toThrow();
  });
  it('neutralizes spreadsheet formulas including whitespace, tabs and fullwidth prefixes', () => {
    for (const input of ['=1+1', '+cmd', '-2', '@NOW()', '  =foo', '\tbad', '\n=foo', '＝1'])
      expect(csvCell(input)).toBe(`"'${input}"`);
    expect(csvCell('a"b,c')).toBe('"a""b,c"');
  });
});

describe('Organization roster hook', () => {
  it('removes private time events before activity page limits and more counts', async () => {
    const b = testBoard(
      { key: 'LEARN' },
      { env: fixedEnv({ start: now.toISOString(), stepMs: 0 }) },
    );
    const id = await b.create('Timeline');
    await b.run(ticketComment, actorId(alice), { id, text: 'Visible project comment' });
    await b.run(worklogAdd, actorId(bob), {
      ticket: id,
      date: '2026-10-01',
      minutes: 30,
      note: 'hidden private time',
      request_id: req(1),
    });
    // Native local board behavior remains exactly as before.
    expect((await b.run(activityList, actorId(alice), { limit: 1 })).value.events[0]?.kind).toBe(
      'worklog_added',
    );
    b.session.organizationPeople = [actorId(alice), actorId(bob)];
    const first = (await b.run(activityList, actorId(alice), { limit: 1 })).value;
    expect(first.events[0]?.kind).toBe('commented');
    expect(first.more).toBe(true);
    const bobFeed = (await b.run(activityList, actorId(alice), { actor: actorId(bob), limit: 1 }))
      .value;
    expect(bobFeed).toEqual({ events: [], more: false });
    expect(JSON.stringify(first)).not.toContain('hidden private time');
  });

  it('recognizes active organization actor mentions without changing persisted board people', async () => {
    const b = testBoard({ key: 'LEARN', people: ['local-person'] });
    const id = await b.create('Mention');
    const before = b.storage.snapshot()['config.json'];
    b.session.organizationPeople = [actorId(alice), actorId(bob)];
    const comment = await b.run(ticketComment, actorId(alice), {
      id,
      text: `Review @${actorId(bob)}`,
    });
    expect(comment.value.mentions).toEqual([actorId(bob)]);
    expect(comment.warnings).toEqual([]);
    expect(b.storage.snapshot()['config.json']).toBe(before);
    const former = await b.run(ticketComment, actorId(alice), { id, text: 'Check @local-person' });
    expect(former.warnings.join(' ')).toContain('local-person');
  });
});
describe('Team attribution stored by native worklog operations', () => {
  it('retains report date allocation and totals after the project timezone changes', async () => {
    const b = testBoard(
      { key: 'LEARN' },
      { env: fixedEnv({ start: '2026-11-01T03:30:00Z', stepMs: 0 }) },
    );
    const id = await b.create('DST');
    const started = (await b.run(timerStart, actorId(alice), { ticket: id, request_id: req(1) }))
      .value.timer;
    if (!started) throw Error('missing timer');
    b.env.set('2026-11-01T06:30:00Z');
    await b.run(timerStop, actorId(alice), { id: started.id, request_id: req(2) });
    let state = (await b.run(timerFinalize, actorId(alice), { id: started.id, request_id: req(3) }))
      .value;
    expect(summarize(state, '2026-10-31', '2026-10-31').total).toBe(30);
    state = (
      await b.run(timeSettings, actorId(alice), {
        timezone: 'Asia/Kolkata',
        target: null,
        request_id: req(4),
      })
    ).value;
    expect(state.timezone).toBe('Asia/Kolkata');
    expect(summarize(state, '2026-10-31', '2026-10-31').total).toBe(30);
    expect(summarize(state, '2026-11-01', '2026-11-01').total).toBe(150);
  });
  it('retries identical time payload once and refuses reused request key with changed details or action', async () => {
    const b = testBoard(
      { key: 'LEARN' },
      { env: fixedEnv({ start: now.toISOString(), stepMs: 0 }) },
    );
    const id = await b.create('Idempotency');
    const input = { ticket: id, date: '2026-10-01', minutes: 30, request_id: req(1) };
    await b.run(worklogAdd, actorId(alice), input);
    await b.run(worklogAdd, actorId(alice), input);
    expect((await b.run(timeReport, actorId(alice))).value.logs).toHaveLength(1);
    expect((await b.refuse(worklogAdd, actorId(alice), { ...input, minutes: 90 })).code).toBe(
      'CONFLICT',
    );
    expect(
      (await b.refuse(timerStart, actorId(alice), { ticket: id, request_id: req(1) })).code,
    ).toBe('CONFLICT');
    const original = (await b.run(timeReport, actorId(alice))).value.logs[0];
    expect(original?.minutes).toBe(30);
    expect(
      (await b.events()).find((e) => e.kind === 'worklog_added')?.data?.request_fingerprint,
    ).toMatch(/^[a-f0-9]{64}$/);
  });

  it('freezes team at add, changes only after date edit, applies to timer save, and excludes tombstones', async () => {
    const m = manifest();
    const b = testBoard(
      { key: 'LEARN' },
      { env: fixedEnv({ start: '2026-12-21T15:00:00Z', stepMs: 0 }) },
    );
    b.session.resolveReportingTeam = (actor, date) => primaryTeamForDate(m, actor, date);
    const id = await b.create('Test');
    const added = (
      await b.run(worklogAdd, actorId(alice), {
        ticket: id,
        date: '2026-10-05',
        minutes: 30,
        note: 'Private original note',
        request_id: req(1),
      })
    ).value.logs[0];
    if (!added) throw Error('missing added');
    expect(added.team_id).toBe(t1);
    m.memberships = m.memberships.filter((x) => x.userId !== alice.id);
    m.memberships.push({ teamId: t2, userId: alice.id, from: '2026-10-01', primary: true });
    const updated = (
      await b.run(worklogEdit, actorId(alice), {
        id: added.id,
        revision: added.revision,
        date: added.date,
        minutes: 45,
        request_id: req(2),
      })
    ).value.logs[0];
    if (!updated) throw Error('missing edit');
    expect(updated.team_id).toBe(t1);
    const shifted = (
      await b.run(worklogEdit, actorId(alice), {
        id: updated.id,
        revision: updated.revision,
        date: '2026-10-06',
        minutes: 45,
        request_id: req(3),
      })
    ).value.logs[0];
    if (!shifted) throw Error('missing edit');
    expect(shifted.team_id).toBe(t2);
    await b.run(worklogDelete, actorId(alice), {
      id: shifted.id,
      revision: shifted.revision,
      request_id: req(4),
    });
    expect((await b.run(timeReport, actorId(alice))).value.logs).toEqual([]);
    const started = (await b.run(timerStart, actorId(alice), { ticket: id, request_id: req(5) }))
      .value.timer;
    if (!started) throw Error('missing timer');
    await b.run(timerStop, actorId(alice), { id: started.id, request_id: req(6) });
    const saved = (
      await b.run(timerFinalize, actorId(alice), {
        id: started.id,
        minutes: 20,
        request_id: req(7),
      })
    ).value.logs[0];
    expect(saved?.team_id).toBe(t2);
  });
  it('requires an admin and explicit reason for cross-author correction; preserves original actor and records correction separately', async () => {
    const b = testBoard(
      { key: 'LEARN' },
      { env: fixedEnv({ start: now.toISOString(), stepMs: 0 }) },
    );
    const id = await b.create('Correction');
    const added = (
      await b.run(worklogAdd, actorId(alice), {
        ticket: id,
        date: '2026-10-05',
        minutes: 30,
        note: 'Private original note',
        request_id: req(1),
      })
    ).value.logs[0];
    if (!added) throw Error('missing log');
    const edit = {
      id: added.id,
      revision: added.revision,
      date: added.date,
      minutes: 55,
      request_id: req(2),
    };
    expect(
      (await b.refuse(worklogEdit, actorId(bob), { ...edit, reason: 'I want to change it' })).code,
    ).toBe('NO_ACCESS');
    b.session.correctReportingTime = true;
    expect((await b.refuse(worklogEdit, actorId(owner), edit)).code).toBe('INVALID_INPUT');
    const changed = (
      await b.run(worklogEdit, actorId(owner), { ...edit, reason: 'Approved duration correction' })
    ).value.logs[0];
    if (!changed) throw Error('missing corrected log');
    expect(changed).toMatchObject({ id: added.id, actor: actorId(alice), minutes: 55 });
    expect((await b.events()).find((e) => e.kind === 'worklog_edited')).toMatchObject({
      actor: actorId(owner),
      data: { corrected_actor: actorId(alice), correction_reason: 'Approved duration correction' },
    });
    expect(
      (
        await b.refuse(worklogDelete, actorId(owner), {
          id: changed.id,
          revision: changed.revision,
          request_id: req(3),
        })
      ).code,
    ).toBe('INVALID_INPUT');
    await b.run(worklogDelete, actorId(owner), {
      id: changed.id,
      revision: changed.revision,
      request_id: req(3),
      reason: 'Duplicate entry',
    });
    expect((await b.run(timeReport, actorId(owner))).value.logs).toEqual([]);
    expect((await b.events()).find((e) => e.kind === 'worklog_deleted')).toMatchObject({
      actor: actorId(owner),
      data: { corrected_actor: actorId(alice), correction_reason: 'Duplicate entry' },
    });
  });
  it('allows an explicitly mapped legacy owner to edit their old record without rewriting author', async () => {
    const b = testBoard(
      { key: 'LEARN' },
      { env: fixedEnv({ start: now.toISOString(), stepMs: 0 }) },
    );
    const id = await b.create('Legacy');
    const added = (
      await b.run(worklogAdd, 'old-owner', {
        ticket: id,
        date: '2026-10-05',
        minutes: 30,
        request_id: req(1),
      })
    ).value.logs[0];
    if (!added) throw Error('missing log');
    const edit = {
      id: added.id,
      revision: added.revision,
      date: added.date,
      minutes: 32,
      request_id: req(2),
    };
    expect((await b.refuse(worklogEdit, actorId(owner), edit)).code).toBe('NO_ACCESS');
    b.session.ownsReportingActor = (actor) => actor === 'old-owner';
    const changed = (await b.run(worklogEdit, actorId(owner), edit)).value.logs[0];
    expect(changed).toMatchObject({ id: added.id, actor: 'old-owner', minutes: 32 });
    expect((await b.events()).find((e) => e.kind === 'worklog_edited')).not.toHaveProperty(
      'data.correction_reason',
    );
  });
});

async function integrationFixture() {
  const env = fixedEnv({ start: now.toISOString(), stepMs: 0 });
  const m = manifest();
  const root = memoryStorage();
  for (const [p, records] of [
    [
      p1,
      [
        [alice, 30],
        [bob, 90],
      ],
    ],
    [p2, [[owner, 60]]],
  ] as [OrgProject, [OrgUser, number][]][]) {
    const b = testBoard({ key: p.key, name: p.name }, { env });
    b.session.resolveReportingTeam = (actor, date) => primaryTeamForDate(m, actor, date);
    const id = await b.create('Shared task');
    for (const [i, [u, minutes]] of records.entries())
      await b.run(worklogAdd, actorId(u), {
        ticket: id,
        date: '2026-10-07',
        minutes,
        note: `secret-note-${u.name}`,
        request_id: req(i),
      });
    await root.commit(
      Object.entries(b.storage.snapshot()).map(([path, content]) => ({
        type: 'write',
        path: `${projectRoot(p.slug)}/${path}`,
        content,
      })),
      'fixture',
    );
  }
  const catalog: OrgSnapshot['catalog'] = {
    version: 1,
    projects: [p1, p2].map(({ workspaceId: _ignored, ...p }) => p),
    requests: [],
  };
  await root.commit(
    [
      { type: 'write', path: CATALOG, content: JSON.stringify(catalog) },
      { type: 'write', path: MANIFEST, content: JSON.stringify(m) },
    ],
    'fixture',
  );
  const appFor = (storeRoot: Storage = root) => {
    const app = new Hono();
    const store = new OrgStore(storeRoot, env);
    registerEffortRoutes(app, {
      env,
      store: async () => store,
      principal: async (r, s) => {
        const id = r.headers.get('x-test-user');
        if (!id) throw fail('NOT_SIGNED_IN', 'Sign in.', 'Sign in first.');
        return activeUser(s, id);
      },
    });
    app.onError((e, c) =>
      isClaraError(e)
        ? c.json({ ok: false, error: { code: e.code, message: e.message } }, statusOf(e) as 400)
        : c.text('unexpected error', 500),
    );
    return { app, store };
  };
  return { root, m, env, appFor };
}
const orgPath = '/api/organization/effort';
const path1 = `/api/workspaces/${w1}/projects/${p1.id}/effort`;
const path2 = `/api/workspaces/${w2}/projects/${p2.id}/effort`;
const get = (app: Hono, path: string, u?: OrgUser) =>
  app.request(`${path + (path.includes('?') ? '&' : '?')}month=2026-10`, {
    headers: u ? { 'x-test-user': u.id } : {},
  });
async function val(res: Response): Promise<EffortValue> {
  expect(res.status).toBe(200);
  const body = (await res.json()) as { ok: boolean; value: EffortValue };
  expect(body.ok).toBe(true);
  return body.value;
}
describe('Effort HTTP routes on an actual Hono handler and native stored boards', () => {
  it('enforces organization/admin vs manager scoped vs own-only; export same scope and audits', async () => {
    const { app, store } = (await integrationFixture()).appFor();
    expect((await get(app, orgPath)).status).toBe(401);
    expect((await val(await get(app, orgPath, owner))).totalMinutes).toBe(180);
    expect((await val(await get(app, `${orgPath}/person/${alice.id}`, owner))).totalMinutes).toBe(
      30,
    );
    expect((await val(await get(app, `${orgPath}/team/${t2}`, owner))).totalMinutes).toBe(90);
    expect((await get(app, orgPath, alice)).status).toBe(403);
    expect((await get(app, `${orgPath}/person/${alice.id}`, alice)).status).toBe(403);
    expect((await val(await get(app, `/api/workspaces/${w1}/effort`, mgr))).totalMinutes).toBe(120);
    expect((await get(app, `/api/workspaces/${w2}/effort`, mgr)).status).toBe(404);
    const mine = await val(await get(app, path1, alice));
    expect(mine).toMatchObject({
      totalMinutes: 30,
      ownOnly: true,
      peopleCount: 1,
      distinctItems: 1,
    });
    expect(JSON.stringify(mine)).not.toContain('Bob');
    expect((await get(app, `${path1}?personId=${bob.id}`, alice)).status).toBe(404);
    expect((await get(app, path2, alice)).status).toBe(404);
    expect((await get(app, path2, solo)).status).toBe(404); // ancestor membership does not grant project.
    expect((await get(app, `${path1}?projectId=${p2.id}`, alice)).status).toBe(404);
    expect((await get(app, `${path1}?workspaceId=${w2}`, alice)).status).toBe(404);
    expect((await get(app, `${path1}?teamId=${t2}`, alice)).status).toBe(404);
    expect((await get(app, path1, outsider)).status).toBe(404);
    expect((await get(app, `${orgPath}/export`, alice)).status).toBe(403);
    const csv = await get(app, `${path1}/export`, alice);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const text = await csv.text();
    expect(text).toContain('Alice');
    expect(text).not.toContain('Bob');
    expect(text).not.toContain('secret-note');
    expect(text.split('\r\n').filter(Boolean)).toHaveLength(2);
    expect(
      (await store.readAudit()).some((e) => e.action === 'effort.export' && e.actor === alice.id),
    ).toBe(true);
  });
  it('includes archived effort only after explicit administrator selection, without exposing it to regular members', async () => {
    const { root, appFor } = await integrationFixture();
    const { store } = appFor();
    const next = await store.snapshot();
    const project = next.catalog.projects.find((p) => p.id === p1.id);
    if (!project) throw Error('missing project');
    project.archived = true;
    await root.commit(
      [{ type: 'write', path: CATALOG, content: JSON.stringify(next.catalog) }],
      'archive',
    );
    const { app } = appFor();
    const global = await val(await get(app, orgPath, owner));
    expect(global.totalMinutes).toBe(60);
    expect(global.filters.projects.find((p) => p.id === p1.id)?.name).toContain('archived');
    expect((await val(await get(app, `${orgPath}?projectId=${p1.id}`, owner))).totalMinutes).toBe(
      120,
    );
    expect((await get(app, path1, alice)).status).toBe(404);
    expect((await get(app, path1, mgr)).status).toBe(404);
  });
  it('refuses an audited CSV export initiated from a third-party site', async () => {
    const { app, store } = (await integrationFixture()).appFor();
    const res = await app.request(`${orgPath}/export?month=2026-10`, {
      headers: { 'x-test-user': owner.id, 'sec-fetch-site': 'cross-site' },
    });
    expect(res.status).toBe(403);
    expect(await store.readAudit()).toEqual([]);
  });
  it('repeats source authorization before delivery, blocks mixed revision and subsequent revoked access', async () => {
    const { root, m, appFor } = await integrationFixture();
    let toggled = false;
    const wrapped: Storage = {
      ...root,
      read: async (path) => {
        if (!toggled && path.startsWith(`${projectRoot(p1.slug)}/tickets/`)) {
          toggled = true;
          m.grants = m.grants.filter((g) => g.userId !== alice.id);
          await root.commit(
            [{ type: 'write', path: MANIFEST, content: JSON.stringify(m) }],
            'revoke',
          );
        }
        return root.read(path);
      },
    };
    const { app } = appFor(wrapped);
    const first = await get(app, path1, alice);
    expect(first.status).toBe(409);
    expect(await first.text()).not.toContain('Shared task');
    expect((await get(app, path1, alice)).status).toBe(404);
  });
  it('rejects stale pagination revision after an intervening write; fresh page succeeds', async () => {
    const { root, appFor } = await integrationFixture();
    const { app } = appFor();
    const first = await val(await get(app, `${orgPath}?limit=1`, owner));
    expect(first.nextRowOffset).toBe(1);
    await root.commit(
      [{ type: 'write', path: 'another.txt', content: 'changed' }],
      'another commit',
    );
    expect(
      (
        await get(
          app,
          `${orgPath}?limit=1&rowOffset=1&revision=${encodeURIComponent(first.revision ?? '')}`,
          owner,
        )
      ).status,
    ).toBe(409);
    expect((await get(app, `${orgPath}?limit=1&rowOffset=1`, owner)).status).toBe(400);
    const fresh = await val(await get(app, `${orgPath}?limit=1`, owner));
    expect(
      (
        await val(
          await get(
            app,
            `${orgPath}?limit=1&rowOffset=1&revision=${encodeURIComponent(fresh.revision ?? '')}`,
            owner,
          ),
        )
      ).totalMinutes,
    ).toBe(180);
  });
});
