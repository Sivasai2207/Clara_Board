/** Organization reporting surface. Authorization precedes every board read, and export
 * uses a CAS-protected audit event before sending any bytes to the caller. */
import type { Context, Hono } from 'hono';
import type { Env } from '../library/env.js';
import { fail } from '../library/errors.js';
import {
  canProject,
  canWorkspace,
  manageProject,
  manageWorkspace,
  requireAdmin,
  roster,
} from '../library/organization/authz.js';
import {
  aggregateEffort,
  type EffortChoice,
  type EffortFilters,
  effortCsv,
  LEGACY,
  parseEffortFilters,
  readEffortBoard,
  UNASSIGNED,
} from '../library/organization/effort.js';
import type { OrgStore } from '../library/organization/store.js';
import {
  isAdmin,
  type OrgProject,
  type OrgSnapshot,
  type OrgUser,
  projects,
} from '../library/organization/types.js';

export interface EffortRoutesContext {
  store(): Promise<OrgStore>;
  principal(req: Request, s: OrgSnapshot): Promise<OrgUser>;
  env: Env;
}
interface Scope {
  workspaceId?: string;
  projectId?: string;
  personId?: string;
  teamId?: string;
}
interface Selection {
  projects: OrgProject[];
  visibleProjects: OrgProject[];
  roster: OrgUser[];
  workspaces: EffortChoice[];
  ownOnly: boolean;
}
const missing = (): never => {
  throw fail('NOT_FOUND', 'Report scope not found.', 'Open an authorized workspace or project.');
};
const denied = (): never => {
  throw fail(
    'NO_ACCESS',
    'This report is not available to your account.',
    'Open your own project effort report or ask an administrator.',
  );
};
const moved = (): never => {
  throw fail(
    'CONFLICT',
    'Organization changed while generating this report.',
    'Refresh and retry.',
  );
};

function mergeScope(f: EffortFilters, s: Scope): EffortFilters {
  const next = { ...f };
  for (const k of ['workspaceId', 'projectId', 'personId', 'teamId'] as const) {
    if (s[k] !== undefined) {
      if (f[k] !== undefined && f[k] !== s[k]) return missing();
      next[k] = s[k];
    }
  }
  return next;
}

/** Route path and filter scope are separate: adding query keys cannot turn a project endpoint
 * into a portfolio report. Normal accounts may only use a project route and own data. */
export function selectEffortScope(
  s: OrgSnapshot,
  u: OrgUser,
  f: EffortFilters,
  scope: Scope,
): Selection {
  const admin = isAdmin(u);
  if (u.status !== 'ACTIVE') return denied();
  if (!scope.workspaceId) requireAdmin(u);
  const all = projects(s);
  const work = s.manifest.workspaces.find((w) => w.id === f.workspaceId);
  if (f.workspaceId && (!work || !canWorkspace(s, u, f.workspaceId) || (!admin && work.archived)))
    return missing();
  let ownOnly = false;
  if (scope.workspaceId) {
    if (!scope.projectId && !manageWorkspace(s, u, scope.workspaceId)) return denied();
    if (scope.projectId) {
      const p = all.find((p) => p.id === scope.projectId && p.workspaceId === scope.workspaceId);
      if (!p || !canProject(s, u, p.id) || (!admin && p.archived)) return missing();
      ownOnly = !manageProject(s, u, p.id);
    }
  }
  const visible = all.filter((p) => {
    if (!canProject(s, u, p.id)) return false;
    if (scope.workspaceId && p.workspaceId !== scope.workspaceId) return false;
    if (scope.projectId && p.id !== scope.projectId) return false;
    const w = s.manifest.workspaces.find((w) => w.id === p.workspaceId);
    return !!w && (admin || (!w.archived && !p.archived));
  });
  if (
    f.projectId &&
    !visible.some(
      (p) => p.id === f.projectId && (!f.workspaceId || p.workspaceId === f.workspaceId),
    )
  )
    return missing();
  if (ownOnly && f.personId && f.personId !== u.id) return missing();
  // For an archived project only admins may request historical data, with explicit selection.
  const selected = visible.filter((p) => {
    if ((f.workspaceId && p.workspaceId !== f.workspaceId) || (f.projectId && p.id !== f.projectId))
      return false;
    const archived =
      p.archived || !!s.manifest.workspaces.find((w) => w.id === p.workspaceId)?.archived;
    return !archived || (admin && f.projectId === p.id);
  });
  const members = new Map<string, OrgUser>();
  const globalPortfolio = !scope.workspaceId && !f.workspaceId && !f.projectId;
  if (admin && globalPortfolio) {
    for (const member of s.manifest.users)
      if (member.status === 'ACTIVE') members.set(member.id, member);
  } else if (ownOnly) members.set(u.id, u);
  else
    for (const p of selected) for (const member of roster(s, p.id)) members.set(member.id, member);
  return {
    projects: selected,
    visibleProjects: visible,
    roster: [...members.values()],
    ownOnly,
    workspaces: s.manifest.workspaces
      .filter(
        (w) =>
          canWorkspace(s, u, w.id) &&
          (!scope.workspaceId || w.id === scope.workspaceId) &&
          (admin || !w.archived),
      )
      .map((w) => ({ id: w.id, name: w.name })),
  };
}

export function registerEffortRoutes(app: Hono, ctx: EffortRoutesContext): void {
  function route(scope: (c: Context) => Scope, exporting = false) {
    return async (c: Context) => {
      if (exporting) {
        const site = c.req.header('sec-fetch-site');
        if (site && site !== 'same-origin' && site !== 'none')
          throw fail(
            'NO_ACCESS',
            'Export must start on Clara’s own page.',
            'Open the report and use Export.',
          );
      }
      const store = await ctx.store();
      const shot = await store.snapshot();
      const user = await ctx.principal(c.req.raw, shot);
      const url = new URL(c.req.url);
      const f = mergeScope(
        parseEffortFilters(url, ctx.env.clock.now(), shot.manifest.timezone),
        scope(c),
      );
      if ((f.rowOffset > 0 || f.itemOffset > 0) && !url.searchParams.get('revision'))
        throw fail(
          'INVALID_INPUT',
          'Report pagination needs its revision.',
          'Reload the first page.',
        );
      if (url.searchParams.has('revision') && url.searchParams.get('revision') !== shot.revision)
        return moved();
      const routeScope = scope(c);
      const selected = selectEffortScope(shot, user, f, routeScope);
      if (exporting && selected.ownOnly && f.personId && f.personId !== user.id) return denied();
      if ((await store.root.version()) !== shot.revision) return moved();
      // Sequential project reads to cap provider concurrency. Recheck revision both before
      // output and at export's audit transaction; no mixed ACL/data revision is returned.
      const boards = [];
      const read = store.readAt(shot.revision);
      for (const project of selected.projects) boards.push(await readEffortBoard(read, project));
      const report = aggregateEffort(shot.manifest, boards, f, {
        ...(selected.ownOnly ? { ownUser: user } : {}),
        roster: selected.roster,
        workspaces: selected.workspaces,
      });
      const visiblePeople = report.visiblePeople;
      const visibleTeams = report.visibleTeams;
      // Nonadmins get the same neutral not-found for an unauthorized filter id as missing id.
      // Admins can query a valid empty person/team even when there were no logs in that period.
      if (
        f.personId &&
        !visiblePeople.has(f.personId) &&
        !(
          isAdmin(user) &&
          (f.personId === LEGACY || shot.manifest.users.some((u) => u.id === f.personId))
        )
      )
        return missing();
      if (
        f.teamId &&
        !visibleTeams.has(f.teamId) &&
        !(
          isAdmin(user) &&
          ([LEGACY, UNASSIGNED].includes(f.teamId) ||
            shot.manifest.teams.some((t) => t.id === f.teamId))
        )
      )
        return missing();
      if ((await store.root.version()) !== shot.revision) return moved();
      if (!exporting) {
        // Filter controls list authorized projects independent of current filters for usability.
        report.value.filters.projects = selected.visibleProjects
          .map((p) => ({
            id: p.id,
            name:
              p.archived || shot.manifest.workspaces.find((w) => w.id === p.workspaceId)?.archived
                ? `${p.name} (archived)`
                : p.name,
          }))
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
          .slice(0, 100);
        if (isAdmin(user)) {
          const teams = new Map(report.value.filters.teams.map((t) => [t.id, t]));
          for (const t of shot.manifest.teams)
            teams.set(t.id, { id: t.id, name: t.archived ? `${t.name} (archived)` : t.name });
          const ordered = [...teams.values()].sort(
            (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
          );
          report.value.filters.teams = ordered.slice(0, 100);
        }
        report.value.revision = shot.revision;
        return c.json({ ok: true, value: report.value }, 200, {
          'cache-control': 'private, no-store',
        });
      }
      const body = effortCsv(report.allocations);
      const target = routeScope.projectId ?? routeScope.workspaceId ?? shot.manifest.id;
      await store.transact(
        user.id,
        'effort.export',
        target,
        undefined,
        { start: f.start, end: f.end },
        async (next, actor) => {
          if (next.revision !== shot.revision) return moved();
          const fresh = await ctx.principal(c.req.raw, next);
          if (fresh.id !== actor.id || fresh.authVersion !== user.authVersion) return denied();
          selectEffortScope(next, fresh, f, routeScope);
          return { result: null };
        },
      );
      return new Response(body, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="clara-effort.csv"',
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    };
  }
  const global = () => ({});
  const workspace = (c: Context) => ({ workspaceId: c.req.param('wid') });
  const project = (c: Context) => ({
    workspaceId: c.req.param('wid'),
    projectId: c.req.param('pid'),
  });
  const person = (c: Context) => ({ personId: c.req.param('uid') });
  const team = (c: Context) => ({ teamId: c.req.param('tid') });
  for (const [path, scoped] of [
    ['/api/organization/effort', global],
    ['/api/organization/effort/person/:uid', person],
    ['/api/organization/effort/team/:tid', team],
    ['/api/workspaces/:wid/effort', workspace],
    ['/api/workspaces/:wid/projects/:pid/effort', project],
  ] as const) {
    app.get(path, route(scoped));
    app.get(`${path}/export`, route(scoped, true));
  }
}
