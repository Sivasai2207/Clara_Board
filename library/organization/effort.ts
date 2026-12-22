/**
 * Organization time reports. All amounts are integer confirmed worklog minutes; a report is
 * scoped by its caller before project storage is opened. Time-only records have project-local
 * dates and must not be shifted to the reporting user's timezone.
 */
import { fail } from '../errors.js';
import { loadLog } from '../log/log.js';
import { loadBoard } from '../ops/load.js';
import { assertSafePath, assertSafePrefix } from '../storage/paths.js';
import type { Storage } from '../storage/types.js';
import { projectRoot } from '../storage/workspace.js';
import {
  allocations,
  dayAdd,
  foldTime,
  localDate,
  monday,
  scopeEpic,
  type TimeTicket,
  timeTicket,
  validDate,
  type Worklog,
} from '../time/model.js';
import { actorId, type OrgManifest, type OrgProject, type OrgUser } from './types.js';

export const UNASSIGNED = 'unassigned';
export const LEGACY = 'legacy';
export const MAX_EFFORT_ROWS = 100_000;
const MAX_CSV_ROWS = 20_000;
const MAX_INTERVALS = 10_000;

export function userForActor(manifest: OrgManifest, actor: string): OrgUser | undefined {
  if (actor.startsWith('agent:') || actor === 'system') return undefined;
  const stable = manifest.users.find((user) => actorId(user) === actor);
  if (stable) return stable;
  const mapped = manifest.users.filter((user) => user.legacyActor === actor);
  return mapped.length === 1 ? mapped[0] : undefined;
}

/** Effective dates are [from, to), ISO date-only. Archived teams remain in history. */
export function primaryTeamForDate(
  manifest: OrgManifest,
  actor: string,
  date: string,
): string | null {
  const user = userForActor(manifest, actor);
  if (!user) return null;
  const memberships = manifest.memberships.filter(
    (m) => m.primary && m.userId === user.id && m.from <= date && (!m.to || m.to > date),
  );
  if (memberships.length > 1)
    throw fail(
      'STORAGE_ERROR',
      'Reporting team history is inconsistent.',
      'Ask an administrator to repair the overlapping team membership dates.',
    );
  const team = memberships[0];
  if (!team) return null;
  if (!manifest.teams.some((t) => t.id === team.teamId))
    throw fail(
      'STORAGE_ERROR',
      'Reporting team history is inconsistent.',
      'Ask an administrator to repair the missing team record.',
    );
  return team.teamId;
}

export interface EffortBoard {
  project: OrgProject;
  logs: Worklog[];
  timezone: string;
  tickets: TimeTicket[];
}
export interface EffortFilters {
  start: string;
  end: string;
  groupBy: 'person' | 'team' | 'project';
  workspaceId?: string;
  projectId?: string;
  personId?: string;
  teamId?: string;
  status?: string;
  epic?: string;
  sprint?: string;
  label?: string;
  type?: string;
  pageSize: number;
  rowOffset: number;
  itemOffset: number;
}
export interface EffortChoice {
  id: string;
  name: string;
}
export interface EffortRow extends EffortChoice {
  minutes: number;
  distinctItems: number;
  peopleCount: number;
  completedItems: number;
}
export interface EffortItem {
  projectId: string;
  projectName: string;
  ticketId: string;
  title: string;
  status: string;
  minutes: number;
}
export interface EffortAllocation extends EffortItem {
  date: string;
  personId: string;
  personName: string;
  teamId: string;
  teamName: string;
}
export interface EffortValue {
  start: string;
  end: string;
  timezoneLabel: string;
  totalMinutes: number;
  distinctItems: number;
  peopleCount: number;
  completedItems: number;
  legacyMinutes: number;
  rows: EffortRow[];
  people: EffortRow[];
  teams: EffortRow[];
  projects: EffortRow[];
  days: { date: string; minutes: number }[];
  weeks: { date: string; minutes: number }[];
  items: EffortItem[];
  ownOnly: boolean;
  filters: {
    people: EffortChoice[];
    teams: EffortChoice[];
    projects: EffortChoice[];
    workspaces: EffortChoice[];
  };
  rowCount: number;
  itemCount: number;
  nextRowOffset: number | null;
  nextItemOffset: number | null;
  revision?: string;
}
const invalid = (message: string): never => {
  throw fail('INVALID_INPUT', message, 'Check the report filters and retry.');
};
const unavailable = (): never => {
  throw fail(
    'STORAGE_ERROR',
    'This effort report is incomplete.',
    'Ask an administrator to check the worklog or board data before reporting totals.',
  );
};

export function parseEffortFilters(url: URL, now: Date, timezone: string): EffortFilters {
  const q = url.searchParams;
  const allowed = new Set([
    'start',
    'end',
    'month',
    'groupBy',
    'workspaceId',
    'projectId',
    'personId',
    'teamId',
    'status',
    'epic',
    'sprint',
    'label',
    'type',
    'limit',
    'rowOffset',
    'itemOffset',
    'revision',
  ]);
  for (const key of q.keys())
    if (!allowed.has(key) || q.getAll(key).length !== 1)
      invalid('Unknown or repeated report filter.');
  const read = (key: string): string | undefined => {
    const v = q.get(key);
    if (v === null || v === '') return undefined;
    if (v.length > 200 || [...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
      invalid('Invalid report filter.');
    return v;
  };
  const today = localDate(now, timezone);
  const month = read('month') ?? today.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month) || !validDate(`${month}-01`))
    invalid('Use a real report month.');
  const monthStart = `${month}-01`;
  const followingMonth = new Date(`${monthStart}T00:00:00Z`);
  followingMonth.setUTCMonth(followingMonth.getUTCMonth() + 1, 0);
  const monthEnd = followingMonth.toISOString().slice(0, 10);
  const start = read('start') ?? monthStart;
  const end = read('end') ?? monthEnd;
  if (
    !validDate(start) ||
    !validDate(end) ||
    start < '1900-01-01' ||
    end > '9998-12-31' ||
    start > end ||
    dayAdd(start, 365) < end
  )
    invalid('Select a valid range of at most 366 days.');
  const groupBy = read('groupBy') ?? 'team';
  if (groupBy !== 'team' && groupBy !== 'person' && groupBy !== 'project')
    return invalid('Unknown report grouping.');
  function number(key: string, fallback: number, min: number, max: number): number {
    const v = read(key);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!/^\d+$/.test(v) || !Number.isSafeInteger(n) || n < min || n > max)
      return invalid('Invalid report page.');
    return n;
  }
  const f: EffortFilters = {
    start,
    end,
    groupBy,
    pageSize: number('limit', 50, 1, 100),
    rowOffset: number('rowOffset', 0, 0, MAX_EFFORT_ROWS),
    itemOffset: number('itemOffset', 0, 0, MAX_EFFORT_ROWS),
  };
  for (const k of [
    'workspaceId',
    'projectId',
    'personId',
    'teamId',
    'status',
    'epic',
    'sprint',
    'label',
    'type',
  ] as const) {
    const v = read(k);
    if (v !== undefined) f[k] = v;
  }
  if (
    f.status &&
    !['backlog', 'todo', 'in_progress', 'blocked', 'in_review', 'done', 'unknown'].includes(
      f.status,
    )
  )
    invalid('Unknown work item status.');
  return f;
}

/** Prefix only trusted catalog slugs; callers cannot choose a file path. Read-only by design. */
export function effortBoardStorage(root: Storage, project: OrgProject): Storage {
  const prefix = projectRoot(project.slug);
  return {
    kind: root.kind,
    read: async (path) => root.read(`${prefix}/${assertSafePath(path)}`),
    readBytes: async (path) => root.readBytes(`${prefix}/${assertSafePath(path)}`),
    list: async (path) => {
      const p = assertSafePrefix(path);
      return (await root.list(p ? `${prefix}/${p}` : prefix)).map((e) => ({
        ...e,
        path: e.path.slice(prefix.length + 1),
      }));
    },
    version: () => root.version(),
    async commit() {
      throw fail(
        'NO_ACCESS',
        'Reporting storage is read-only.',
        'Use project operations for changes.',
      );
    },
  };
}
export async function readEffortBoard(root: Storage, project: OrgProject): Promise<EffortBoard> {
  const storage = effortBoardStorage(root, project);
  const [board, log] = await Promise.all([loadBoard(storage), loadLog(storage)]);
  if (
    board.problems.length ||
    log.problems.length ||
    board.config.key !== project.key ||
    board.config.name !== project.name
  )
    return unavailable();
  const time = foldTime(log.events);
  return {
    project,
    logs: time.logs,
    timezone: time.timezone,
    tickets: [
      ...[...board.tickets.values()].map((t) => timeTicket(t, false)),
      ...[...board.archived.values()].map((t) => timeTicket(t, true)),
    ],
  };
}

function safeLog(l: Worklog): void {
  if (
    !l ||
    typeof l.actor !== 'string' ||
    typeof l.ticket !== 'string' ||
    typeof l.id !== 'string' ||
    !validDate(l.date) ||
    !Number.isSafeInteger(l.minutes) ||
    l.minutes < 1 ||
    l.minutes > 1_000_000 ||
    typeof l.timezone !== 'string' ||
    (l.team_id !== undefined && l.team_id !== null && typeof l.team_id !== 'string')
  )
    unavailable();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: l.timezone });
  } catch {
    unavailable();
  }
  if (l.intervals !== undefined) {
    if (!Array.isArray(l.intervals) || l.intervals.length > MAX_INTERVALS) unavailable();
    let previousEnd = -Infinity;
    let total = 0;
    for (const i of l.intervals) {
      const start = Date.parse(i.start),
        end = Date.parse(i.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start < previousEnd)
        unavailable();
      previousEnd = end;
      total += end - start;
      if (total > 732 * 86400000) unavailable();
    }
  }
}

function choice(id: string, name: string): EffortChoice {
  return { id, name };
}
function sortedChoices(rows: Iterable<EffortChoice>): EffortChoice[] {
  return [...rows].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
interface Acc extends EffortChoice {
  minutes: number;
  items: Set<string>;
  people: Set<string>;
  done: Set<string>;
}
function accumulate(map: Map<string, Acc>, id: string, name: string, r?: EffortAllocation) {
  let a = map.get(id);
  if (!a) {
    a = { id, name, minutes: 0, items: new Set(), people: new Set(), done: new Set() };
    map.set(id, a);
  }
  if (!r) return;
  const key = JSON.stringify([r.projectId, r.ticketId]);
  a.minutes += r.minutes;
  a.items.add(key);
  // Unmapped identities are a separate aggregate; don't invent a distinct person count.
  if (r.personId !== LEGACY) a.people.add(r.personId);
  if (r.status === 'done') a.done.add(key);
}
function rowList(map: Map<string, Acc>): EffortRow[] {
  return [...map.values()]
    .map((a) => ({
      id: a.id,
      name: a.name,
      minutes: a.minutes,
      distinctItems: a.items.size,
      peopleCount: a.people.size,
      completedItems: a.done.size,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
function teamForLog(m: OrgManifest, log: Worklog, user: OrgUser | undefined): string {
  if (log.actor.startsWith('agent:')) return LEGACY;
  if (!user) return LEGACY;
  const team = log.team_id !== undefined ? log.team_id : primaryTeamForDate(m, log.actor, log.date);
  if (team === null) return UNASSIGNED;
  if (!m.teams.some((t) => t.id === team)) return unavailable();
  return team;
}
function teamName(m: OrgManifest, id: string): string {
  if (id === LEGACY) return 'Legacy / unmapped';
  if (id === UNASSIGNED) return 'Unassigned';
  return m.teams.find((t) => t.id === id)?.name ?? 'Former team';
}

/**
 * Aggregates only authorized boards and roster choices supplied by the route. A normal member
 * contributes only their own rows; do not even enumerate another actor's identifiers or notes.
 */
export function aggregateEffort(
  manifest: OrgManifest,
  boards: EffortBoard[],
  f: EffortFilters,
  options: {
    ownUser?: OrgUser;
    roster: OrgUser[];
    workspaces: EffortChoice[];
  },
): {
  value: EffortValue;
  allocations: EffortAllocation[];
  visiblePeople: Set<string>;
  visibleTeams: Set<string>;
} {
  const own = options.ownUser;
  const peopleChoices = new Map<string, EffortChoice>();
  const teamChoices = new Map<string, EffortChoice>();
  const projectChoices = new Map<string, EffortChoice>();
  const personRows = new Map<string, Acc>(),
    teamRows = new Map<string, Acc>(),
    projectRows = new Map<string, Acc>();
  const entries: EffortAllocation[] = [];
  const activeRoster = own ? [own] : options.roster;
  for (const u of activeRoster) peopleChoices.set(u.id, choice(u.id, u.name || u.login));
  for (const u of activeRoster) {
    const reportTeam = primaryTeamForDate(manifest, actorId(u), f.end) ?? UNASSIGNED;
    // A date-bound membership is consulted only for people visible in this selected scope.
    teamChoices.set(reportTeam, choice(reportTeam, teamName(manifest, reportTeam)));
    if (!f.teamId || f.teamId === reportTeam)
      if (!f.personId || f.personId === u.id) accumulate(personRows, u.id, u.name || u.login);
    if ((!f.teamId || f.teamId === reportTeam) && (!f.personId || f.personId === u.id))
      accumulate(teamRows, reportTeam, teamName(manifest, reportTeam));
  }
  let checked = 0;
  for (const b of boards) {
    projectChoices.set(b.project.id, choice(b.project.id, b.project.name));
    if (f.workspaceId && f.workspaceId !== b.project.workspaceId) continue;
    if (f.projectId && f.projectId !== b.project.id) continue;
    accumulate(projectRows, b.project.id, b.project.name);
    const tickets = new Map(b.tickets.map((t) => [t.id, t]));
    for (const log of b.logs) {
      if (++checked > MAX_EFFORT_ROWS)
        return invalid('Too many logs for an interactive report. Limit the project scope.');
      const user = userForActor(manifest, log.actor);
      // All other logs are invisible to an ordinary user. Even corrupt co-worker data must not
      // leak that co-worker's identity in a personalized report.
      if (own && user?.id !== own.id) continue;
      safeLog(log);
      const pId = user?.id ?? LEGACY;
      const pName = user ? user.name || user.login : 'Legacy / unmapped';
      const tId = teamForLog(manifest, log, user);
      const tName = teamName(manifest, tId);
      const portions = allocations(log, log.timezone).filter(
        (a) => a.date >= f.start && a.date <= f.end && a.minutes > 0,
      );
      if (!portions.length) continue;
      const t = tickets.get(log.ticket);
      const status = t?.status ?? 'unknown';
      peopleChoices.set(pId, choice(pId, pName));
      teamChoices.set(tId, choice(tId, tName));
      if (
        (f.personId && f.personId !== pId) ||
        (f.teamId && f.teamId !== tId) ||
        (f.status && f.status !== status) ||
        (f.type && f.type !== t?.type) ||
        (f.sprint && f.sprint !== t?.sprint) ||
        (f.label && !t?.labels.includes(f.label)) ||
        (f.epic && (!t || scopeEpic(t, b.tickets) !== f.epic))
      )
        continue;
      for (const a of portions) {
        if (entries.length >= MAX_EFFORT_ROWS)
          return invalid('Too many result rows. Narrow the reporting period and project scope.');
        const row: EffortAllocation = {
          date: a.date,
          projectId: b.project.id,
          projectName: b.project.name,
          ticketId: log.ticket,
          title: t?.title ?? 'Historical work item',
          status,
          minutes: a.minutes,
          personId: pId,
          personName: pName,
          teamId: tId,
          teamName: tName,
        };
        entries.push(row);
        accumulate(personRows, pId, pName, row);
        accumulate(teamRows, tId, tName, row);
        accumulate(projectRows, b.project.id, b.project.name, row);
      }
    }
  }
  const all = new Map<string, Acc>();
  accumulate(all, 'total', 'Total');
  const daysMap = new Map<string, number>(),
    weeksMap = new Map<string, number>();
  const itemMap = new Map<string, EffortItem>();
  for (const e of entries) {
    accumulate(all, 'total', 'Total', e);
    daysMap.set(e.date, (daysMap.get(e.date) ?? 0) + e.minutes);
    const w = monday(e.date);
    weeksMap.set(w, (weeksMap.get(w) ?? 0) + e.minutes);
    const key = JSON.stringify([e.projectId, e.ticketId]);
    const existing = itemMap.get(key);
    if (existing) existing.minutes += e.minutes;
    else
      itemMap.set(key, {
        projectId: e.projectId,
        projectName: e.projectName,
        ticketId: e.ticketId,
        title: e.title,
        status: e.status,
        minutes: e.minutes,
      });
  }
  const days: EffortValue['days'] = [];
  for (let date = f.start; date <= f.end; date = dayAdd(date, 1))
    days.push({ date, minutes: daysMap.get(date) ?? 0 });
  const weeks: EffortValue['weeks'] = [];
  for (let date = monday(f.start); date <= f.end; date = dayAdd(date, 7))
    weeks.push({ date, minutes: weeksMap.get(date) ?? 0 });
  const people = rowList(personRows),
    teams = rowList(teamRows),
    projects = rowList(projectRows);
  const grouped = f.groupBy === 'person' ? people : f.groupBy === 'project' ? projects : teams;
  const items = [...itemMap.values()].sort(
    (a, b) =>
      a.projectName.localeCompare(b.projectName) ||
      a.projectId.localeCompare(b.projectId) ||
      a.ticketId.localeCompare(b.ticketId, undefined, { numeric: true }),
  );
  const total = rowList(all)[0];
  if (!total) return unavailable();
  const value: EffortValue = {
    start: f.start,
    end: f.end,
    timezoneLabel: 'Project-local dates (Monday weeks)',
    totalMinutes: total.minutes,
    distinctItems: total.distinctItems,
    peopleCount: total.peopleCount,
    completedItems: total.completedItems,
    legacyMinutes: entries
      .filter((r) => r.personId === LEGACY)
      .reduce((sum, r) => sum + r.minutes, 0),
    rows: grouped.slice(f.rowOffset, f.rowOffset + f.pageSize),
    people: people.slice(0, 100),
    teams: teams.slice(0, 100),
    projects: projects.slice(0, 100),
    days,
    weeks,
    items: items.slice(f.itemOffset, f.itemOffset + f.pageSize),
    ownOnly: !!own,
    filters: {
      people: sortedChoices(peopleChoices.values()).slice(0, 100),
      teams: sortedChoices(teamChoices.values()).slice(0, 100),
      projects: sortedChoices(projectChoices.values()).slice(0, 100),
      workspaces: sortedChoices(options.workspaces).slice(0, 100),
    },
    rowCount: grouped.length,
    itemCount: items.length,
    nextRowOffset: f.rowOffset + f.pageSize < grouped.length ? f.rowOffset + f.pageSize : null,
    nextItemOffset: f.itemOffset + f.pageSize < items.length ? f.itemOffset + f.pageSize : null,
  };
  return {
    value,
    allocations: entries,
    visiblePeople: new Set(peopleChoices.keys()),
    visibleTeams: new Set(teamChoices.keys()),
  };
}

/** CSV cell quoting includes spreadsheet formula neutralization (even after spaces/tab/newline). */
export function csvCell(value: string | number): string {
  let s = String(value);
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+\-@\t\r\n＝＋－＠]/u.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}
export function effortCsv(entries: EffortAllocation[]): string {
  if (entries.length > MAX_CSV_ROWS)
    return invalid('Export exceeds 20,000 rows. Narrow the reporting period and project scope.');
  const cols = [
    'date',
    'project_id',
    'project',
    'person_id',
    'person',
    'team_id',
    'team',
    'ticket',
    'minutes',
    'current_status',
  ];
  const rows = entries.map((e) => [
    e.date,
    e.projectId,
    e.projectName,
    e.personId,
    e.personName,
    e.teamId,
    e.teamName,
    e.ticketId,
    e.minutes,
    e.status,
  ]);
  return (
    [cols.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n') +
    '\r\n'
  );
}
