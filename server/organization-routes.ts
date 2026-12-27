/** Organization REST surface. Each request is authorized against the same snapshot as its
 * response; each mutation is reauthorized inside the storage CAS transaction. */
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Env } from '../library/env.js';
import { fail } from '../library/errors.js';
import {
  addMembership,
  addProject,
  addTeam,
  addWorkspace,
  candidates,
  changeGrant,
  createProjectSchema,
  createTeamSchema,
  createWorkspaceSchema,
  editProject,
  editProjectSchema,
  editTeam,
  editTeamSchema,
  editUser,
  editUserSchema,
  editWorkspace,
  editWorkspaceSchema,
  endMembership,
  findTeam,
  grantSchema,
  invalid,
  inviteSchema,
  inviteUser,
  loginSchema,
  lookupUser,
  membershipSchema,
  parse,
  personAccess,
  revokeInvite,
  revokeSchema,
  rosterView,
  scopeProject,
  scopeWorkspace,
  settingsSchema,
  viewProject,
  viewWorkspace,
  visibleWorkspaces,
} from '../library/organization/admin.js';
import { canProject, canWorkspace, requireAdmin } from '../library/organization/authz.js';
import type { OrgStore } from '../library/organization/store.js';
import {
  isAdmin,
  type OrgSnapshot,
  type OrgUser,
  projects,
} from '../library/organization/types.js';
import type { Change } from '../library/storage/types.js';
import { isJson, readBody } from './http.js';
import { readLoginHistory } from './organization-login-history.js';

export interface OrganizationRoutesContext {
  store(): Promise<OrgStore>;
  principal(req: Request, s: OrgSnapshot): Promise<OrgUser>;
  resolveLogin(login: string): Promise<{ id: string; login: string; name: string }>;
  env: Env;
}
type Mutation = (
  s: OrgSnapshot,
  u: OrgUser,
  store: OrgStore,
  raw: unknown,
  c: Context,
) => Promise<{ result: unknown; changes?: Change[] }> | { result: unknown; changes?: Change[] };
type Read = (s: OrgSnapshot, u: OrgUser, store: OrgStore, c: Context) => Promise<unknown> | unknown;
const pageRevisions = new WeakMap<Context, string>();
const pageSchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  cursor: z.string().max(256).optional(),
});
function page<T>(c: Context, rows: T[]) {
  const parsed = parse(pageSchema, {
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
    cursor: c.req.query('cursor'),
  });
  const revision = pageRevisions.get(c);
  let offset = parsed.offset;
  if (parsed.cursor !== undefined) {
    if (c.req.query('offset') !== undefined) return invalid('Choose either cursor or offset.');
    let payload: string;
    try {
      payload = atob(parsed.cursor);
    } catch {
      return invalid('Malformed page cursor.');
    }
    const match = /^([a-zA-Z0-9]+):(\d{1,6})$/.exec(payload);
    if (!match) return invalid('Malformed page cursor.');
    if (match[1] !== revision)
      throw fail(
        'CONFLICT',
        'The collection changed while you were paging.',
        'Restart from the first page.',
      );
    offset = parse(pageSchema, { offset: match[2] }).offset;
  }
  if (offset + parsed.limit < rows.length) {
    c.header('x-next-offset', String(offset + parsed.limit));
    if (revision) c.header('x-next-cursor', btoa(`${revision}:${offset + parsed.limit}`));
  }
  return rows.slice(offset, offset + parsed.limit);
}
const query = (c: Context, name: string, max = 120) => {
  const value = c.req.query(name);
  if (value !== undefined && value.length > max) return invalid('Filter is too long.');
  return value;
};
const p = (c: Context, key: string) => {
  const value = c.req.param(key);
  if (!value) return invalid('Missing resource identifier.');
  return value;
};
const adminRead =
  (read: Read): Read =>
  (s, u, store, c) => {
    requireAdmin(u);
    return read(s, u, store, c);
  };
const stable = <T extends { id: string }>(items: T[]) =>
  [...items].sort((a, b) => a.id.localeCompare(b.id));
const adminUser = (s: OrgSnapshot, target: OrgUser) => ({
  ...target,
  projectCount: projects(s).filter((p) => canProject(s, target, p.id)).length,
});
const rosterPage = (c: Context, r: ReturnType<typeof rosterView>) => {
  const q = query(c, 'q')?.trim().toLowerCase();
  const matches = q
    ? r.members.filter((m) =>
        [m.name, m.login, m.role, m.access].join(' ').toLowerCase().includes(q),
      )
    : r.members;
  return { ...r, total: matches.length, members: page(c, stable(matches)) };
};

export function registerOrgRoutes(app: Hono, ctx: OrganizationRoutesContext): void {
  // Fresh branch/ACL checks; no positive permission snapshot carried between requests.
  const read = (handler: Read) => async (c: Context) => {
    const store = await ctx.store();
    const s = await store.snapshot(),
      u = await ctx.principal(c.req.raw, s);
    pageRevisions.set(c, s.revision);
    const value = await handler(s, u, store, c);
    // Disallow serving a mixed-revision result assembled from multiple storage reads. A new
    // request will reauthorize and retry rather than returning stale admin-only content.
    if ((await store.root.version()) !== s.revision)
      throw fail('CONFLICT', 'Organization changed.', 'Refresh and retry.');
    return c.json({ ok: true, value });
  };
  const write =
    (action: string, target: (c: Context) => string, handler: Mutation) => async (c: Context) => {
      const store = await ctx.store(),
        s = await store.snapshot(),
        u = await ctx.principal(c.req.raw, s);
      const key = c.req.header('idempotency-key');
      if (key && !/^[A-Za-z0-9_-]{8,128}$/.test(key)) return invalid('Invalid Idempotency-Key.');
      let raw: unknown = {};
      if (c.req.method !== 'DELETE' || c.req.header('content-type')) {
        if (!isJson(c.req.header('content-type'))) return invalid('Expected JSON.');
        const body = await readBody(c.req.raw, 16384);
        if (body === undefined) return invalid('Request is too large.');
        try {
          raw = JSON.parse(body || '{}');
        } catch {
          return invalid('Invalid JSON.');
        }
      }
      // Never record raw credentials or arbitrary input in audit; store receives the body
      // only for receipt fingerprinting. target is validated inside the transaction.
      const value = await store.transact(u.id, action, target(c), key, raw, (at, actor) => {
        if (actor.authVersion !== u.authVersion)
          throw fail('NOT_SIGNED_IN', 'Session has changed.', 'Sign in again.');
        return handler(at, actor, store, raw, c);
      });
      return c.json({ ok: true, value });
    };

  app.get(
    '/api/organization/account/login-history',
    read(async (_s, user, store) => ({ entries: await readLoginHistory(store, user) })),
  );
  app.get(
    '/api/organization/overview',
    read(
      adminRead(async (s, _u, store) => {
        const active = s.manifest.users.filter((u) => u.status === 'ACTIVE');
        return {
          workspaces: s.manifest.workspaces.length,
          projects: s.catalog.projects.length,
          activeUsers: active.length,
          pendingUsers: s.manifest.users.filter((u) => u.status === 'INVITED').length,
          unassignedUsers: active.filter(
            (u) => !isAdmin(u) && !projects(s).some((p) => canProject(s, u, p.id)),
          ).length,
          teams: s.manifest.teams.filter((t) => !t.archived).length,
          recentAudit: (await store.readAudit())
            .sort((a, b) => b.at.localeCompare(a.at))
            .slice(0, 10),
        };
      }),
    ),
  );
  app.get(
    '/api/organization/users',
    read(
      adminRead((s, _u, _store, c) => {
        const q = query(c, 'q')?.toLowerCase(),
          role = query(c, 'role'),
          status = query(c, 'status'),
          excludeSuspended = query(c, 'excludeSuspended'),
          team = query(c, 'team'),
          workspace = query(c, 'workspace');
        if (
          (role && !['OWNER', 'ADMIN', 'USER'].includes(role)) ||
          (status && !['ACTIVE', 'INVITED', 'SUSPENDED'].includes(status))
        )
          return invalid('Unknown role or status.');
        if (excludeSuspended !== undefined && !['true', 'false'].includes(excludeSuspended))
          return invalid('Invalid excludeSuspended filter.');
        const today = ctx.env.clock.now().toISOString().slice(0, 10);
        return page(
          c,
          stable(
            s.manifest.users.filter(
              (u) =>
                (!q || `${u.login} ${u.name}`.toLowerCase().includes(q)) &&
                (!role || u.role === role) &&
                (!status || u.status === status) &&
                (excludeSuspended !== 'true' || u.status !== 'SUSPENDED') &&
                (!team ||
                  s.manifest.memberships.some(
                    (m) =>
                      m.teamId === team &&
                      m.userId === u.id &&
                      m.from <= today &&
                      (!m.to || m.to > today),
                  )) &&
                (!workspace || canWorkspace(s, u, workspace)),
            ),
          ).map((u) => adminUser(s, u)),
        );
      }),
    ),
  );
  app.post(
    '/api/organization/users',
    write(
      'user.invite',
      () => 'organization',
      async (s, u, _store, raw) => {
        requireAdmin(u);
        const input = parse(inviteSchema, raw);
        const resolved = await ctx.resolveLogin(input.githubLogin);
        return inviteUser(s, u, ctx.env, resolved, input);
      },
    ),
  );
  app.get(
    '/api/organization/users/:uid',
    read(
      adminRead((s, u, _store, c) => {
        const user = lookupUser(s, p(c, 'uid'));
        return {
          user: adminUser(s, user),
          ...personAccess(s, u, user, ctx.env),
          grants: s.manifest.grants.filter((g) => g.userId === user.id),
          teams: s.manifest.memberships.filter((m) => m.userId === user.id),
          projects: projects(s).filter((p) => canProject(s, user, p.id)),
          workspaces: s.manifest.workspaces.filter((w) => canWorkspace(s, user, w.id)),
        };
      }),
    ),
  );
  app.patch(
    '/api/organization/users/:uid',
    write(
      'user.update',
      (c) => p(c, 'uid'),
      (s, u, _store, raw, c) => editUser(s, u, ctx.env, p(c, 'uid'), parse(editUserSchema, raw)),
    ),
  );
  app.post(
    '/api/organization/invitations/:iid/revoke',
    write(
      'invitation.revoke',
      (c) => p(c, 'iid'),
      (s, u, _store, raw, c) => {
        parse(z.strictObject({}), raw);
        return revokeInvite(s, u, p(c, 'iid'));
      },
    ),
  );
  app.get(
    '/api/organization/access',
    read(
      adminRead((s, _u, _store, c) => {
        const userId = query(c, 'userId'),
          scopeId = query(c, 'scopeId'),
          scope = query(c, 'scope');
        if (scope && !['workspace', 'project'].includes(scope)) return invalid('Unknown scope.');
        const rows = s.manifest.grants
          .filter(
            (g) =>
              (!userId || g.userId === userId) &&
              (!scopeId || g.scopeId === scopeId) &&
              (!scope || g.scope === scope),
          )
          .sort((a, b) =>
            (a.scope + a.scopeId + a.userId).localeCompare(b.scope + b.scopeId + b.userId),
          );
        return page(c, rows);
      }),
    ),
  );
  app.get(
    '/api/organization/teams',
    read(
      adminRead((s, _u, _store, c) => {
        const q = query(c, 'q')?.toLowerCase(),
          today = ctx.env.clock.now().toISOString().slice(0, 10);
        return page(
          c,
          stable(s.manifest.teams.filter((t) => !q || t.name.toLowerCase().includes(q))).map(
            (t) => ({
              ...t,
              memberCount: new Set(
                s.manifest.memberships
                  .filter((m) => m.teamId === t.id && m.from <= today && (!m.to || m.to > today))
                  .map((m) => m.userId),
              ).size,
            }),
          ),
        );
      }),
    ),
  );
  app.post(
    '/api/organization/teams',
    write(
      'team.create',
      () => 'organization',
      (s, u, _store, raw) => addTeam(s, u, ctx.env, parse(createTeamSchema, raw)),
    ),
  );
  app.get(
    '/api/organization/teams/:tid',
    read(
      adminRead((s, _u, _store, c) => {
        const team = findTeam(s, p(c, 'tid'));
        const members = s.manifest.memberships
          .filter((m) => m.teamId === team.id)
          .sort((a, b) => a.from.localeCompare(b.from) || a.userId.localeCompare(b.userId));
        return {
          team,
          members: page(c, members).map((m) => ({ ...m, user: lookupUser(s, m.userId) })),
        };
      }),
    ),
  );
  app.patch(
    '/api/organization/teams/:tid',
    write(
      'team.update',
      (c) => p(c, 'tid'),
      (s, u, _store, raw, c) => editTeam(s, u, p(c, 'tid'), parse(editTeamSchema, raw)),
    ),
  );
  app.on(
    ['POST', 'PUT'],
    '/api/organization/teams/:tid/members/:uid',
    write(
      'team.member.add',
      (c) => `${p(c, 'tid')}/${p(c, 'uid')}`,
      (s, u, _store, raw, c) =>
        addMembership(s, u, p(c, 'tid'), p(c, 'uid'), parse(membershipSchema, raw)),
    ),
  );
  app.delete(
    '/api/organization/teams/:tid/members/:uid',
    write(
      'team.member.end',
      (c) => `${p(c, 'tid')}/${p(c, 'uid')}`,
      (s, u, _store, raw, c) => endMembership(s, u, p(c, 'tid'), p(c, 'uid'), raw),
    ),
  );
  app.get(
    '/api/organization/audit',
    read(
      adminRead(async (_s, _u, store, c) => {
        const action = query(c, 'action'),
          actor = query(c, 'actor'),
          q = query(c, 'q')?.trim().toLowerCase();
        return page(
          c,
          (await store.readAudit())
            .filter(
              (e) =>
                (!action || e.action === action) &&
                (!actor || e.actor === actor) &&
                (!q || [e.actor, e.action, e.target, e.detail].join(' ').toLowerCase().includes(q)),
            )
            .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)),
        );
      }),
    ),
  );
  app.get(
    '/api/organization/settings',
    read(
      adminRead((s) => ({
        id: s.manifest.id,
        name: s.manifest.name,
        timezone: s.manifest.timezone,
        ownerId: s.manifest.ownerId,
      })),
    ),
  );
  app.patch(
    '/api/organization/settings',
    write(
      'organization.settings',
      () => 'organization',
      (s, u, _store, raw) => {
        requireAdmin(u);
        const input = parse(settingsSchema, raw);
        Object.assign(s.manifest, input);
        return {
          result: {
            name: s.manifest.name,
            timezone: s.manifest.timezone,
            ownerId: s.manifest.ownerId,
          },
        };
      },
    ),
  );

  app.get(
    '/api/workspaces',
    read((s, u, _store, c) => page(c, stable(visibleWorkspaces(s, u)))),
  );
  app.post(
    '/api/workspaces',
    write(
      'workspace.create',
      () => 'organization',
      (s, u, _store, raw) => addWorkspace(s, u, ctx.env, parse(createWorkspaceSchema, raw)),
    ),
  );
  app.get(
    '/api/workspaces/:wid',
    read((s, u, _store, c) => viewWorkspace(s, u, scopeWorkspace(s, u, p(c, 'wid')))),
  );
  app.patch(
    '/api/workspaces/:wid',
    write(
      'workspace.update',
      (c) => p(c, 'wid'),
      (s, u, store, raw, c) =>
        editWorkspace(s, u, store.root, p(c, 'wid'), parse(editWorkspaceSchema, raw)),
    ),
  );
  app.get(
    '/api/workspaces/:wid/projects',
    read((s, u, _store, c) => {
      const w = scopeWorkspace(s, u, p(c, 'wid'));
      return page(
        c,
        stable(projects(s).filter((p) => p.workspaceId === w.id && canProject(s, u, p.id))).map(
          (p) => viewProject(s, u, p),
        ),
      );
    }),
  );
  app.post(
    '/api/workspaces/:wid/projects',
    write(
      'project.create',
      (c) => p(c, 'wid'),
      (s, u, store, raw, c) =>
        addProject(s, u, store.root, ctx.env, p(c, 'wid'), parse(createProjectSchema, raw)),
    ),
  );
  app.get(
    '/api/workspaces/:wid/projects/:pid',
    read((s, u, _store, c) => viewProject(s, u, scopeProject(s, u, p(c, 'wid'), p(c, 'pid')))),
  );
  app.patch(
    '/api/workspaces/:wid/projects/:pid',
    write(
      'project.update',
      (c) => p(c, 'pid'),
      (s, u, store, raw, c) =>
        editProject(s, u, store.root, p(c, 'wid'), p(c, 'pid'), parse(editProjectSchema, raw)),
    ),
  );

  for (const scope of ['workspace', 'project'] as const) {
    const url =
      scope === 'workspace' ? '/api/workspaces/:wid' : '/api/workspaces/:wid/projects/:pid';
    const scopeId = (c: Context) => p(c, scope === 'workspace' ? 'wid' : 'pid');
    const check = (s: OrgSnapshot, u: OrgUser, c: Context) =>
      scope === 'workspace'
        ? scopeWorkspace(s, u, p(c, 'wid'))
        : scopeProject(s, u, p(c, 'wid'), p(c, 'pid'));
    app.get(
      `${url}/members`,
      read((s, u, _store, c) => {
        check(s, u, c);
        return rosterPage(c, rosterView(s, u, scope, scopeId(c), ctx.env));
      }),
    );
    app.get(
      `${url}/member-candidates`,
      read((s, u, _store, c) => {
        check(s, u, c);
        return candidates(
          s,
          u,
          scope,
          scopeId(c),
          parse(loginSchema, c.req.query('login')),
          ctx.env,
        );
      }),
    );
    app.put(
      `${url}/members/:uid`,
      write(
        `${scope}.grant`,
        (c) => `${scopeId(c)}/${p(c, 'uid')}`,
        (s, u, _store, raw, c) => {
          check(s, u, c);
          return changeGrant(
            s,
            u,
            ctx.env,
            scope,
            scopeId(c),
            p(c, 'uid'),
            parse(grantSchema, raw).role,
          );
        },
      ),
    );
    app.delete(
      `${url}/members/:uid`,
      write(
        `${scope}.revoke`,
        (c) => `${scopeId(c)}/${p(c, 'uid')}`,
        (s, u, _store, raw, c) => {
          check(s, u, c);
          return changeGrant(
            s,
            u,
            ctx.env,
            scope,
            scopeId(c),
            p(c, 'uid'),
            null,
            parse(revokeSchema, raw).cascade,
          );
        },
      ),
    );
  }
}
