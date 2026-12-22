import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { fixedEnv } from '../../../library/env.js';
import { fail, isClaraError } from '../../../library/errors.js';
import { parseConfig } from '../../../library/format/config.js';
import { execute } from '../../../library/ops/engine.js';
import { ticketCreate } from '../../../library/ops/tickets.js';
import { timerDiscard, timerStart, timerStop } from '../../../library/ops/time.js';
import { activeUser } from '../../../library/organization/authz.js';
import { OrgStore } from '../../../library/organization/store.js';
import {
  actorId,
  MANIFEST,
  type OrgManifest,
  type OrgUser,
} from '../../../library/organization/types.js';
import { memoryStorage } from '../../../library/storage/memory.js';
import { CATALOG, projectRoot } from '../../../library/storage/workspace.js';
import { statusOf } from '../../../server/http.js';
import { registerOrgRoutes } from '../../../server/organization-routes.js';

function testApp() {
  const env = fixedEnv({ start: '2026-12-21T12:00:00Z', stepMs: 1 });
  const user = (githubId: string, login: string, role: OrgUser['role'] = 'USER'): OrgUser => ({
    id: crypto.randomUUID(),
    githubId,
    login,
    name: login,
    role,
    status: 'ACTIVE',
    authVersion: 1,
    createdAt: env.clock.now().toISOString(),
  });
  const owner = user('1', 'owner', 'OWNER'),
    admin = user('2', 'admin', 'ADMIN'),
    alice = user('3', 'alice'),
    bob = user('4', 'bob'),
    manager = user('5', 'manager'),
    other = user('6', 'other');
  const manifest: OrgManifest = {
    id: crypto.randomUUID(),
    version: 3,
    ownerId: owner.id,
    name: 'Synthetic',
    timezone: 'America/New_York',
    users: [owner, admin, alice, bob, manager, other],
    workspaces: [],
    projectWorkspaces: {},
    grants: [],
    teams: [],
    memberships: [],
    credentials: [],
    receipts: {},
    createdAt: env.clock.now().toISOString(),
  };
  const root = memoryStorage({
    [MANIFEST]: JSON.stringify(manifest),
    [CATALOG]: JSON.stringify({ version: 1, projects: [], requests: [] }),
  });
  const store = new OrgStore(root, env);
  const app = new Hono();
  app.onError((e, c) =>
    isClaraError(e)
      ? c.json({ ok: false, error: { code: e.code, message: e.message } }, statusOf(e) as 400)
      : c.json({ error: String(e) }, 500),
  );
  registerOrgRoutes(app, {
    store: async () => store,
    env,
    principal: async (req, s) => {
      const id = req.headers.get('x-test-identity');
      if (!id) throw fail('NOT_SIGNED_IN', 'Sign in.', 'Sign in.');
      return activeUser(s, id);
    },
    resolveLogin: async (login) => ({ id: '1000', login, name: 'Synthetic invite' }),
  });
  // Test-only identity injection; production auth is separately exercised at hosted entry point.
  const call = (
    u: OrgUser | undefined,
    path: string,
    method = 'GET',
    body?: unknown,
    key?: string,
  ) =>
    app.request(`https://clara.example.invalid${path}`, {
      method,
      headers: {
        ...(u ? { 'x-test-identity': u.id } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const value = async (u: OrgUser, path: string, method = 'GET', body?: unknown, key?: string) => {
    const r = await call(u, path, method, body, key),
      json = await r.json();
    expect(r.status, JSON.stringify(json)).toBe(200);
    return json.value;
  };
  const setup = async () => {
    const w = await value(owner, '/api/workspaces', 'POST', { name: 'Learning' }),
      w2 = await value(admin, '/api/workspaces', 'POST', { name: 'Personal' });
    const a = await value(owner, `/api/workspaces/${w.id}/projects`, 'POST', {
        name: 'AI',
        key: 'AI',
      }),
      b = await value(owner, `/api/workspaces/${w.id}/projects`, 'POST', {
        name: 'Python',
        key: 'PY',
      }),
      c = await value(admin, `/api/workspaces/${w2.id}/projects`, 'POST', {
        name: 'Maya',
        key: 'MAYA',
      });
    const scope = (w: { id: string }, p: { id: string }) =>
      `/api/workspaces/${w.id}/projects/${p.id}`;
    const ap = scope(w, a),
      bp = scope(w, b),
      cp = scope(w2, c);
    await value(owner, `${ap}/members/${alice.id}`, 'PUT', { role: 'MEMBER' });
    await value(owner, `${bp}/members/${bob.id}`, 'PUT', { role: 'MEMBER' });
    await value(owner, `/api/workspaces/${w.id}/members/${manager.id}`, 'PUT', { role: 'MANAGER' });
    await value(owner, `/api/workspaces/${w.id}/members/${other.id}`, 'PUT', { role: 'MEMBER' });
    return { w, w2, a, b, c, ap, bp, cp };
  };
  return { store, root, env, owner, admin, alice, bob, manager, other, call, value, setup };
}

describe('organization management routes and ACL', () => {
  it('allows only active admins to create workspaces and projects; preserves native config', async () => {
    const t = testApp();
    const { w, a, ap } = await t.setup();
    expect((await t.call(undefined, '/api/workspaces')).status).toBe(401);
    expect(
      (await t.call(t.alice, '/api/workspaces', 'POST', { name: 'Unauthorized' })).status,
    ).toBe(403);
    expect(
      (
        await t.call(t.manager, `/api/workspaces/${w.id}/projects`, 'POST', {
          name: 'Unauthorized',
          key: 'NO',
        })
      ).status,
    ).toBe(403);
    const native = await t.root.read(`${projectRoot(a.slug)}/config.json`);
    expect(parseConfig(native?.content ?? '').key).toBe('AI');
    expect((await t.call(t.alice, ap, 'PATCH', { name: 'Unauthorized' })).status).toBe(403);
    await t.value(t.owner, ap, 'PATCH', { name: 'Renamed', revision: 1 });
    expect(
      parseConfig((await t.root.read(`${projectRoot(a.slug)}/config.json`))?.content ?? '').name,
    ).toBe('Renamed');
    expect((await t.call(t.owner, ap, 'PATCH', { name: 'Stale', revision: 1 })).status).toBe(409);
    const snap = await t.store.snapshot();
    expect(snap.catalog.projects.find((p) => p.id === a.id)?.name).toBe('Renamed');
  });
  it('allows identical project keys in distinct workspaces while keeping globally unique slugs', async () => {
    const t = testApp();
    const { w, w2, a } = await t.setup();
    const b = await t.value(t.owner, `/api/workspaces/${w2.id}/projects`, 'POST', {
      name: 'AI',
      key: 'AI',
    });
    expect(b.key).toBe(a.key);
    expect(b.slug).not.toBe(a.slug);
    expect(
      (
        await t.call(t.owner, `/api/workspaces/${w.id}/projects`, 'POST', {
          name: 'Duplicate',
          key: 'AI',
        })
      ).status,
    ).toBe(409);
    expect((await t.store.snapshot()).catalog.projects.filter((p) => p.key === 'AI')).toHaveLength(
      2,
    );
  });
  it('returns only authorized scopes; workspace membership never grants sibling board visibility', async () => {
    const t = testApp();
    const { w, w2, a, b, ap, bp, cp } = await t.setup();
    const workspaces = await t.value(t.alice, '/api/workspaces');
    expect(workspaces.map((x: { id: string }) => x.id)).toEqual([w.id]);
    expect(workspaces[0].projects.map((x: { id: string }) => x.id)).toEqual([a.id]);
    expect((await t.call(t.alice, bp)).status).toBe(404);
    expect((await t.call(t.alice, cp)).status).toBe(404);
    expect((await t.call(t.alice, `/api/workspaces/${w2.id}/projects/${a.id}`)).status).toBe(404);
    expect((await t.call(t.other, ap)).status).toBe(404);
    expect((await t.value(t.other, `/api/workspaces/${w.id}`)).projects).toEqual([]);
    expect(
      (await t.value(t.manager, `/api/workspaces/${w.id}/projects`))
        .map((x: { id: string }) => x.id)
        .sort(),
    ).toEqual([a.id, b.id].sort());
    expect((await t.call(t.manager, cp)).status).toBe(404);
    expect((await t.value(t.admin, '/api/workspaces')).length).toBe(2);
  });
  it('supports both grant paths via shared endpoint; hides directory/candidates, protects manager privileges', async () => {
    const t = testApp();
    const { ap, bp, w } = await t.setup();
    const roster = await t.value(t.alice, `${ap}/members`);
    expect(roster.canGrant).toBe(false);
    expect(roster.members.map((x: { id: string }) => x.id)).toContain(t.alice.id);
    expect(roster.members.map((x: { id: string }) => x.id)).not.toContain(t.bob.id);
    expect(roster.members.find((x: { id: string }) => x.id === t.alice.id).actor).toBe(
      actorId(t.alice),
    );
    expect((await t.call(t.alice, '/api/organization/users')).status).toBe(403);
    expect((await t.call(t.alice, `${ap}/member-candidates?login=bob`)).status).toBe(403);
    expect(
      (await t.call(t.alice, `${ap}/members/${t.bob.id}`, 'PUT', { role: 'MEMBER' })).status,
    ).toBe(403);
    expect(
      (await t.call(t.manager, `${ap}/members/${t.bob.id}`, 'PUT', { role: 'MANAGER' })).status,
    ).toBe(403);
    expect(
      (await t.call(t.manager, `/api/workspaces/${w.id}/members/${t.manager.id}`, 'DELETE')).status,
    ).toBe(403);
    expect(await t.value(t.manager, `${ap}/member-candidates?login=bob`)).toEqual([
      { id: t.bob.id, name: 'bob', login: 'bob' },
    ]);
    await t.value(t.manager, `${ap}/members/${t.bob.id}`, 'PUT', { role: 'MEMBER' });
    const detail = await t.value(t.owner, `/api/organization/users/${t.bob.id}`);
    expect(detail.grants.length).toBe(2);
    await t.value(t.owner, `${ap}/members/${t.bob.id}`, 'DELETE');
    expect((await t.call(t.bob, ap)).status).toBe(404);
    expect((await t.call(t.bob, bp)).status).toBe(200);
  });
  it('reports direct and inherited grants and only offers authorized roster actions', async () => {
    const t = testApp();
    const { ap, bp, w } = await t.setup();
    const row = async (caller: OrgUser, path: string, target: OrgUser) =>
      (await t.value(caller, `${path}/members`)).members.find(
        (member: { id: string }) => member.id === target.id,
      );

    expect(await row(t.owner, ap, t.manager)).toMatchObject({
      role: 'MANAGER',
      directRole: null,
      inherited: true,
      canEditDirectRole: false,
      canRemoveDirectAccess: false,
    });
    expect(await row(t.owner, ap, t.owner)).toMatchObject({
      role: 'OWNER',
      directRole: null,
      inherited: true,
      canEditDirectRole: false,
      canRemoveDirectAccess: false,
    });
    expect(await row(t.admin, `/api/workspaces/${w.id}`, t.alice)).toMatchObject({
      directRole: null,
      access: 'INHERITED',
      inherited: true,
      canEditDirectRole: false,
      canRemoveDirectAccess: false,
    });
    expect(await row(t.manager, ap, t.alice)).toMatchObject({
      directRole: 'MEMBER',
      inherited: false,
      canEditDirectRole: false,
      canRemoveDirectAccess: true,
    });
    expect(await row(t.alice, ap, t.alice)).toMatchObject({
      canEditDirectRole: false,
      canRemoveDirectAccess: false,
    });

    await t.value(t.owner, `${ap}/members/${t.manager.id}`, 'PUT', { role: 'MEMBER' });
    expect(await row(t.owner, ap, t.manager)).toMatchObject({
      role: 'MANAGER',
      directRole: 'MEMBER',
      inherited: true,
      canEditDirectRole: true,
      canRemoveDirectAccess: true,
    });
    expect(await row(t.manager, ap, t.manager)).toMatchObject({
      canEditDirectRole: false,
      canRemoveDirectAccess: false,
    });
    await t.value(t.owner, `${ap}/members/${t.alice.id}`, 'PUT', { role: 'MANAGER' });
    expect(await row(t.manager, ap, t.alice)).toMatchObject({
      canEditDirectRole: false,
      canRemoveDirectAccess: false,
    });
    await t.value(t.owner, `${ap}/members/${t.alice.id}`, 'PUT', { role: 'MEMBER' });
    expect(await row(t.owner, ap, t.alice)).toMatchObject({
      role: 'MEMBER',
      directRole: 'MEMBER',
    });

    await t.value(t.owner, `${ap}/members/${t.manager.id}`, 'DELETE');
    expect(await row(t.owner, ap, t.manager)).toMatchObject({
      role: 'MANAGER',
      directRole: null,
      inherited: true,
    });
    expect((await t.call(t.manager, ap)).status).toBe(200);

    await t.value(t.owner, ap, 'PATCH', { archived: true });
    expect(await row(t.owner, ap, t.alice)).toMatchObject({
      canEditDirectRole: false,
      canRemoveDirectAccess: true,
    });
    await t.value(t.manager, `${ap}/members/${t.alice.id}`, 'DELETE');
    expect(await row(t.owner, ap, t.alice)).toBeUndefined();
    expect((await t.call(t.alice, ap)).status).toBe(404);
    expect((await t.call(t.bob, bp)).status).toBe(200);
  });
  it('uses verified GitHub identity invitation, explicit admin grant and protected owner; revokes and reinvites', async () => {
    const t = testApp();
    const { a, ap } = await t.setup();
    const invited = await t.value(t.admin, '/api/organization/users', 'POST', {
      githubLogin: 'new-user',
      projectIds: [a.id],
    });
    expect(invited.githubId).toBe('1000');
    expect(invited.status).toBe('INVITED');
    expect(invited.inviteExpires).toBeTruthy();
    expect((await t.call(invited, ap)).status).toBe(403);
    expect(
      (
        await t.call(t.admin, `/api/organization/users/${invited.id}`, 'PATCH', {
          status: 'ACTIVE',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await t.call(t.admin, '/api/organization/users', 'POST', {
          githubLogin: 'new-user',
          role: 'ADMIN',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await t.call(t.admin, `/api/organization/users/${t.owner.id}`, 'PATCH', {
          status: 'SUSPENDED',
        })
      ).status,
    ).toBe(403);
    expect(
      (await t.call(t.admin, `/api/organization/users/${t.alice.id}`, 'PATCH', { role: 'ADMIN' }))
        .status,
    ).toBe(403);
    await t.value(t.admin, `/api/organization/invitations/${invited.id}/revoke`, 'POST', {});
    const reinvited = await t.value(t.admin, '/api/organization/users', 'POST', {
      githubLogin: 'new-user',
    });
    expect(reinvited.id).toBe(invited.id);
    expect((await t.value(t.owner, `/api/organization/users/${invited.id}`)).grants).toHaveLength(
      0,
    );
    const credId = crypto.randomUUID();
    await t.store.transact(t.owner.id, 'credential.fixture', credId, undefined, {}, (s) => {
      s.manifest.credentials.push({
        id: credId,
        digest: 'a'.repeat(64),
        userId: t.alice.id,
        projectId: a.id,
        label: 'test-only',
        scopes: ['tickets:read'],
        createdAt: '2026-12-21T00:00:00.000Z',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      return { result: true };
    });
    await t.value(t.owner, `/api/organization/users/${t.alice.id}`, 'PATCH', {
      status: 'SUSPENDED',
    });
    expect((await t.call(t.alice, ap)).status).toBe(403);
    await t.value(t.owner, `/api/organization/users/${t.alice.id}`, 'PATCH', { status: 'ACTIVE' });
    expect((await t.call(t.alice, ap)).status).toBe(200);
    expect(
      (await t.store.snapshot()).manifest.credentials.find((c) => c.id === credId)?.revokedAt,
    ).toBeTruthy();
  });
  it('preserves date-effective teams, rejects overlaps and exposes audit only to admins', async () => {
    const t = testApp();
    const a = await t.value(t.owner, '/api/organization/teams', 'POST', { name: 'Team A' }),
      b = await t.value(t.owner, '/api/organization/teams', 'POST', { name: 'Team B' });
    const ap = `/api/organization/teams/${a.id}/members/${t.alice.id}`,
      bp = `/api/organization/teams/${b.id}/members/${t.alice.id}`;
    await t.value(t.owner, ap, 'POST', { from: '2026-10-01', primary: true });
    expect((await t.call(t.owner, bp, 'POST', { from: '2026-10-15', primary: true })).status).toBe(
      409,
    );
    await t.value(t.owner, bp, 'POST', { from: '2026-10-15', primary: false });
    await t.value(t.owner, ap, 'DELETE', { effectiveTo: '2026-10-31' });
    // Adjacent half-open membership intervals do not overlap.
    await t.value(t.owner, ap, 'POST', { from: '2026-10-31', primary: true });
    expect((await t.call(t.alice, '/api/organization/audit')).status).toBe(403);
    const audit = await t.value(t.owner, '/api/organization/audit');
    expect(audit.some((a: { action: string }) => a.action === 'team.member.end')).toBe(true);
    expect(
      (await t.call(t.admin, '/api/organization/settings', 'PATCH', { name: 'No' })).status,
    ).toBe(403);
    expect(
      (await t.value(t.owner, '/api/organization/settings', 'PATCH', { timezone: 'UTC' })).timezone,
    ).toBe('UTC');
  });
  it('archives and restores without board data loss, refuses active/pending timers', async () => {
    const t = testApp();
    const { w, a, ap } = await t.setup();
    const config = (await t.root.read(`${projectRoot(a.slug)}/config.json`))?.content;
    const prefix = `${projectRoot(a.slug)}/`;
    const seed = Object.fromEntries(
      Object.entries(t.root.snapshot())
        .filter(([path]) => path.startsWith(prefix))
        .map(([path, text]) => [path.slice(prefix.length), text]),
    );
    const board = memoryStorage(seed),
      session = { storage: board, env: t.env };
    const ticket = (
      await execute(ticketCreate, session, actorId(t.alice), { title: 'Archive timer test' })
    ).value.ticket.id;
    const sync = async () =>
      t.root.commit(
        Object.entries(board.snapshot())
          .filter(([path, text]) => text !== seed[path])
          .map(([path, content]) => ({ type: 'write', path: prefix + path, content })),
        'fixture',
      );
    const timer = (
      await execute(timerStart, session, actorId(t.alice), {
        ticket,
        request_id: 'start-test-timer',
      })
    ).value.timer;
    if (!timer) throw Error('Missing timer fixture');
    await sync();
    expect((await t.call(t.owner, ap, 'PATCH', { archived: true })).status).toBe(409);
    expect(
      (await t.call(t.owner, `/api/workspaces/${w.id}`, 'PATCH', { archived: true })).status,
    ).toBe(409);
    await execute(timerStop, session, actorId(t.alice), {
      id: timer.id,
      request_id: 'stop-test-timer',
    });
    await sync();
    expect((await t.call(t.owner, ap, 'PATCH', { archived: true })).status).toBe(409);
    await execute(timerDiscard, session, actorId(t.alice), {
      id: timer.id,
      request_id: 'discard-test-timer',
      confirm: true,
    });
    await sync();
    await t.value(t.owner, `/api/workspaces/${w.id}`, 'PATCH', { archived: true });
    expect(
      (await t.call(t.owner, `/api/workspaces/${w.id}/projects`, 'POST', { name: 'No', key: 'NO' }))
        .status,
    ).toBe(403);
    expect((await t.value(t.alice, ap)).canChange).toBe(false);
    await t.value(t.owner, `/api/workspaces/${w.id}`, 'PATCH', { archived: false });
    expect((await t.value(t.alice, ap)).canChange).toBe(true);
    expect((await t.root.read(`${projectRoot(a.slug)}/config.json`))?.content).toBe(config);
  });
  it('keeps competing writes atomic and never returns a stale sensitive receipt to a demoted admin', async () => {
    const t = testApp();
    const outcomes = await Promise.all([
      t.call(t.owner, '/api/workspaces', 'POST', { name: 'Alpha' }),
      t.call(t.admin, '/api/workspaces', 'POST', { name: 'Beta' }),
    ]);
    expect(outcomes.map((r) => r.status)).toEqual([200, 200]);
    expect((await t.value(t.owner, '/api/workspaces')).length).toBe(2);
    await t.value(
      t.admin,
      '/api/organization/users',
      'POST',
      { githubLogin: 'new-user' },
      'invite-123',
    );
    await t.value(t.owner, `/api/organization/users/${t.admin.id}`, 'PATCH', { role: 'USER' });
    const replay = await t.call(
      t.admin,
      '/api/organization/users',
      'POST',
      { githubLogin: 'new-user' },
      'invite-123',
    );
    expect([200, 403]).toContain(replay.status);
    expect(JSON.stringify(await replay.json())).not.toContain('1000');
  });
  it('uses bounded pagination and rejects mismatched repeated create request', async () => {
    const t = testApp();
    const first = await t.call(t.owner, '/api/organization/users?limit=2');
    expect((await first.json()).value).toHaveLength(2);
    expect(first.headers.get('x-next-offset')).toBe('2');
    const cursor = first.headers.get('x-next-cursor');
    expect(cursor).toBeTruthy();
    const second = await t.call(
      t.owner,
      `/api/organization/users?limit=2&cursor=${encodeURIComponent(cursor ?? '')}`,
    );
    expect((await second.json()).value).toHaveLength(2);

    expect((await t.call(t.owner, '/api/organization/users?limit=101')).status).toBe(400);
    await t.value(t.owner, '/api/workspaces', 'POST', { name: 'One' }, 'request-abc');
    expect(
      (
        await t.call(
          t.owner,
          `/api/organization/users?limit=2&cursor=${encodeURIComponent(cursor ?? '')}`,
        )
      ).status,
    ).toBe(409);

    await t.value(t.owner, '/api/workspaces', 'POST', { name: 'One' }, 'request-abc');
    expect(
      (await t.call(t.owner, '/api/workspaces', 'POST', { name: 'Two' }, 'request-abc')).status,
    ).toBe(409);
    expect((await t.value(t.owner, '/api/workspaces')).length).toBe(1);
  });
});
