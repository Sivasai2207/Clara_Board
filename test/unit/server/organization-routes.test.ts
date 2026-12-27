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
  it('searches audit history before paging without changing ordering, permissions or legacy reads', async () => {
    const t = testApp();
    const entries = Array.from({ length: 101 }, (_, i) => ({
      id: String(i).padStart(3, '0'),
      at: '2026-12-01T00:00:00Z',
      actor: i < 50 ? 'first-actor' : 'second-actor',
      action: 'scope.update',
      target: i === 0 ? 'oldest+target&more' : 'ordinary',
      detail: i < 51 ? 'some detail' : '',
    }));
    await t.root.commit(
      entries.map((e) => ({
        type: 'write',
        path: `organization/audit/2026-12/${e.id}.json`,
        content: JSON.stringify(e),
      })),
      'seed synthetic audit',
    );
    const revision = await t.root.version();
    const url = '/api/organization/audit';
    const read = (query: string) => t.value(t.admin, url + '?' + query);
    const newest = [...entries].reverse();
    expect(await read('limit=50')).toEqual(newest.slice(0, 50));
    expect(await read('limit=51&offset=100&q=%20')).toEqual([entries[0]]);
    expect(await read('q=%20OLDEST%2Btarget%26more%20')).toEqual([entries[0]]);
    expect(await read('q=first-actor&limit=51')).toHaveLength(50);
    expect(await read('q=DETAIL&limit=51')).toHaveLength(51);
    expect(await read('q=detail&limit=51&offset=50')).toEqual([entries[0]]);
    expect(await read('q=scope.update&actor=second-actor&action=scope.update&limit=51')).toEqual(
      newest.slice(0, 51),
    );
    expect(await read('q=oldest&actor=second-actor')).toEqual([]);
    expect(await read('q=oldest&action=scope.other')).toEqual([]);
    expect(await read('q=.*')).toEqual([]);
    expect((await t.call(t.owner, url + '?q=' + 'x'.repeat(121))).status).toBe(400);
    expect((await t.call(t.alice, url + '?q=oldest')).status).toBe(403);
    expect((await t.call(undefined, url + '?q=oldest')).status).toBe(401);
    expect(await t.root.version()).toBe(revision);
  });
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
  it('lists all projects and atomically edits direct access without altering inherited access', async () => {
    const t = testApp();
    const { a, b, c, ap, bp, cp } = await t.setup();
    const credential = (projectId: string) => ({
      id: crypto.randomUUID(),
      digest: crypto.randomUUID().replaceAll('-', '').repeat(2),
      userId: t.alice.id,
      projectId,
      label: 'test-only',
      scopes: ['tickets:read'],
      createdAt: '2026-12-21T00:00:00.000Z',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    const path = `/api/organization/users/${t.alice.id}`;
    await t.value(t.owner, `${ap}/members/${t.alice.id}`, 'PUT', { role: 'MANAGER' });
    const detail = await t.value(t.admin, path);
    expect(detail).toMatchObject({ canEditRole: true, canEditProjectAccess: true });
    expect(detail.projectAccess.map((p: { id: string }) => p.id).sort()).toEqual(
      [a.id, b.id, c.id].sort(),
    );
    expect(detail.projectAccess).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: a.id, directRole: 'MANAGER', effective: true }),
        expect.objectContaining({ id: b.id, directRole: null, effective: false }),
        expect.objectContaining({ id: c.id, directRole: null, effective: false }),
      ]),
    );
    await t.value(t.admin, path, 'PATCH', {
      role: 'ADMIN',
      revision: detail.revision,
      projectAccess: { add: [c.id], remove: [] },
    });
    const keepCredential = credential(a.id);
    const revokeCredential = credential(c.id);
    await t.store.transact(t.owner.id, 'credential.fixture', t.alice.id, undefined, {}, (s) => {
      s.manifest.credentials.push(keepCredential, revokeCredential);
      return { result: true };
    });
    const elevated = await t.value(t.owner, path);
    expect(elevated.user.role).toBe('ADMIN');
    expect(elevated.projectAccess).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: a.id, directRole: 'MANAGER', effective: true }),
        expect.objectContaining({ id: b.id, directRole: null, effective: true }),
        expect.objectContaining({ id: c.id, directRole: 'MEMBER', effective: true }),
      ]),
    );
    expect((await t.call(t.alice, '/api/organization/users')).status).toBe(200);
    const stale = await t.call(t.admin, path, 'PATCH', {
      role: 'USER',
      revision: detail.revision,
      projectAccess: { add: [b.id], remove: [c.id] },
    });
    expect(stale.status).toBe(409);
    expect((await t.value(t.admin, path)).revision).toBe(elevated.revision);
    await t.value(t.admin, path, 'PATCH', {
      role: 'USER',
      revision: elevated.revision,
      projectAccess: { add: [b.id], remove: [c.id] },
    });
    expect((await t.call(t.alice, ap)).status).toBe(200);
    expect((await t.call(t.alice, bp)).status).toBe(200);
    expect((await t.call(t.alice, cp)).status).toBe(404);
    expect((await t.call(t.alice, '/api/organization/users')).status).toBe(403);
    const credentials = (await t.store.snapshot()).manifest.credentials;
    expect(credentials.find((entry) => entry.id === revokeCredential.id)?.revokedAt).toBeTruthy();
    expect(credentials.find((entry) => entry.id === keepCredential.id)?.revokedAt).toBeUndefined();
    const manager = `/api/organization/users/${t.manager.id}`;
    await t.value(t.owner, `${ap}/members/${t.manager.id}`, 'PUT', { role: 'MEMBER' });
    await t.value(t.admin, manager, 'PATCH', {
      revision: (await t.value(t.admin, manager)).revision,
      projectAccess: { add: [], remove: [a.id] },
    });
    const inherited = await t.value(t.admin, manager);
    expect(inherited.projectAccess).toContainEqual(
      expect.objectContaining({
        id: a.id,
        directRole: null,
        effective: true,
        accessSource: 'WORKSPACE',
      }),
    );
    expect((await t.call(t.manager, ap)).status).toBe(200);
  });

  it('rejects non-admin, owner-target and archived grants without partial writes', async () => {
    const t = testApp();
    const { a, b, ap, bp } = await t.setup();
    const ownerPath = `/api/organization/users/${t.owner.id}`;
    const ownerDetail = await t.value(t.admin, ownerPath);
    expect(ownerDetail).toMatchObject({ canEditRole: false, canEditProjectAccess: false });
    const alicePath = `/api/organization/users/${t.alice.id}`;
    await t.value(t.owner, bp, 'PATCH', { archived: true });
    const aliceDetail = await t.value(t.admin, alicePath);
    const archived = aliceDetail.projectAccess.find((p: { id: string }) => p.id === b.id);
    expect(archived).toMatchObject({ archived: true, canAddDirect: false });
    const before = await t.store.snapshot();
    expect(
      (
        await t.call(t.manager, alicePath, 'PATCH', {
          role: 'ADMIN',
          revision: aliceDetail.revision,
          projectAccess: { add: [], remove: [a.id] },
        })
      ).status,
    ).toBe(403);
    for (const patch of [
      { role: 'USER' },
      { status: 'SUSPENDED' },
      {
        projectAccess: { add: [], remove: [a.id] },
      },
    ]) {
      expect((await t.call(t.admin, ownerPath, 'PATCH', patch)).status).toBe(403);
    }
    expect(
      (
        await t.call(t.admin, alicePath, 'PATCH', {
          role: 'ADMIN',
          revision: aliceDetail.revision,
          projectAccess: { add: [b.id], remove: [a.id] },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await t.call(t.admin, alicePath, 'PATCH', {
          role: 'ADMIN',
          revision: aliceDetail.revision,
          projectAccess: { add: [a.id], remove: [a.id] },
        })
      ).status,
    ).toBe(400);
    expect((await t.store.snapshot()).revision).toBe(before.revision);
    expect((await t.call(t.alice, ap)).status).toBe(200);
    expect((await t.value(t.owner, alicePath)).user.role).toBe('USER');
  });

  it('lets an administrator invite another administrator without bypassing GitHub acceptance', async () => {
    const t = testApp();
    const invite = await t.value(t.admin, '/api/organization/users', 'POST', {
      githubLogin: 'another-admin',
      role: 'ADMIN',
    });
    expect(invite).toMatchObject({ role: 'ADMIN', status: 'INVITED', githubId: '1000' });
    expect((await t.call(invite, '/api/organization/users')).status).toBe(403);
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
        await t.call(t.admin, `/api/organization/users/${t.owner.id}`, 'PATCH', {
          status: 'SUSPENDED',
        })
      ).status,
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
  it('does not let Project People invite-or-grant expand an existing GitHub identity', async () => {
    const t = testApp();
    const { a, b, ap } = await t.setup();
    const entry = await t.value(t.admin, '/api/organization/users', 'POST', {
      githubLogin: 'new-user',
      projectIds: [a.id],
      requireNew: true,
    });
    const defaultDirectory = await t.value(t.admin, '/api/organization/users');
    expect(defaultDirectory).toContainEqual(
      expect.objectContaining({ id: entry.id, login: 'new-user', status: 'INVITED' }),
    );
    const filteredDirectory = await t.value(
      t.admin,
      '/api/organization/users?q=new-user&status=INVITED',
    );
    expect(filteredDirectory).toHaveLength(1);
    expect(filteredDirectory[0].id).toBe(entry.id);
    const pendingRoster = await t.value(t.admin, `${ap}/members`);
    expect(pendingRoster.members).toContainEqual(
      expect.objectContaining({ id: entry.id, status: 'INVITED', directRole: 'MEMBER' }),
    );
    const regularRoster = await t.value(t.alice, `${ap}/members`);
    expect(regularRoster.members).not.toContainEqual(expect.objectContaining({ id: entry.id }));
    const before = await t.store.snapshot();
    expect(
      (
        await t.call(t.admin, '/api/organization/users', 'POST', {
          githubLogin: 'alias-of-the-same-fixture-identity',
          projectIds: [b.id],
          requireNew: true,
        })
      ).status,
    ).toBe(409);
    expect((await t.store.snapshot()).revision).toBe(before.revision);
    const detail = await t.value(t.owner, `/api/organization/users/${entry.id}`);
    expect(detail.grants).toHaveLength(1);
    expect(detail.grants[0].scopeId).toBe(a.id);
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
      (await t.value(t.admin, '/api/organization/settings', 'PATCH', { name: 'Renamed' })).name,
    ).toBe('Renamed');
    expect(
      (await t.call(t.alice, '/api/organization/settings', 'PATCH', { name: 'No' })).status,
    ).toBe(403);
    expect(
      (await t.value(t.owner, '/api/organization/settings', 'PATCH', { timezone: 'UTC' })).timezone,
    ).toBe('UTC');
  });
  it('pins the open membership; rejected dates, stale forms and denied calls cannot write or change history', async () => {
    const t = testApp();
    const team = await t.value(t.owner, '/api/organization/teams', 'POST', { name: 'Dates' });
    const path = `/api/organization/teams/${team.id}/members/${t.alice.id}`;
    await t.value(t.owner, path, 'POST', { from: '2026-09-07', to: '2026-09-18' });
    await t.value(t.owner, path, 'POST', { from: '2026-10-01' });
    const pin = { expectedFrom: '2026-10-01', effectiveTo: '2026-10-25' };
    const before = await t.store.snapshot();
    const audit = await t.store.readAudit();
    for (const effectiveTo of ['2026-09-10', '2026-09-30', '2026-10-01', '2026-02-30', 'bad']) {
      const r = await t.call(t.owner, path, 'DELETE', { ...pin, effectiveTo });
      expect(r.status).toBe(400);
      expect((await r.json()).error.code).toBe('INVALID_INPUT');
    }
    expect((await t.call(t.owner, path, 'DELETE', { ...pin, expectedFrom: 'bad' })).status).toBe(
      400,
    );
    for (const effectiveTo of ['2026-09-30', '2026-10-01']) {
      expect((await t.call(t.owner, path, 'DELETE', { effectiveTo })).status).toBe(400);
    }
    for (const absent of [
      path.replace(team.id, crypto.randomUUID()),
      path.replace(t.alice.id, crypto.randomUUID()),
      path.replace(t.alice.id, t.bob.id),
    ]) {
      expect((await t.call(t.owner, absent, 'DELETE', pin)).status).toBe(404);
      expect((await t.call(t.alice, absent, 'DELETE', pin)).status).toBe(403);
    }
    expect((await t.call(t.alice, path, 'DELETE', pin)).status).toBe(403);
    expect((await t.call(undefined, path, 'DELETE', pin)).status).toBe(401);
    expect(
      (await t.call(t.owner, path, 'DELETE', { ...pin, expectedFrom: '2026-09-07' })).status,
    ).toBe(409);
    expect((await t.store.snapshot()).revision).toBe(before.revision);
    expect(await t.store.readAudit()).toEqual(audit);
    await t.value(t.admin, path, 'DELETE', pin);
    const stale = { ...pin, effectiveTo: '2026-10-12' };
    for (const next of [false, true]) {
      if (next) await t.value(t.owner, path, 'POST', { from: '2026-11-01' });
      const at = await t.store.snapshot();
      const response = await t.call(t.owner, path, 'DELETE', stale);
      expect(response.status).toBe(409);
      expect((await response.json()).error).toMatchObject({
        code: 'CONFLICT',
        message: expect.stringMatching(/reload/i),
      });
      expect((await t.store.snapshot()).revision).toBe(at.revision);
      expect(at.manifest.memberships.find((m) => m.from === pin.expectedFrom)?.to).toBe(
        pin.effectiveTo,
      );
      expect(at.manifest.memberships.find((m) => m.from === '2026-09-07')?.to).toBe('2026-09-18');
      expect(at.manifest.memberships.find((m) => m.from === '2026-11-01')?.to).toBeUndefined();
      expect(at.manifest.grants).toEqual(before.manifest.grants);
    }
    // Existing, intentional API users can still shorten a closed interval when no row is pinned.
    expect(await t.value(t.admin, path, 'DELETE', { effectiveTo: '2026-09-10' })).toMatchObject({
      from: '2026-09-07',
      to: '2026-09-10',
    });
  });
  it('rechecks the selected row on a racing close, replays the winning key once, and accepts a leap-day boundary', async () => {
    const t = testApp();
    const team = await t.value(t.owner, '/api/organization/teams', 'POST', { name: 'Race' });
    const path = `/api/organization/teams/${team.id}/members/${t.alice.id}`;
    const expectedFrom = '2028-02-28';
    await t.value(t.owner, path, 'POST', { from: expectedFrom });
    const actors = [t.owner, t.admin] as const;
    const keys = ['owner-end-once', 'admin-end-once'] as const;
    const body = { expectedFrom, effectiveTo: '2028-02-29' };
    const requests = await Promise.all(
      actors.map((actor, i) => t.call(actor, path, 'DELETE', body, keys[i])),
    );
    expect(requests.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = requests[0]?.status === 200 ? 0 : 1;
    expect(await t.value(actors[winner], path, 'DELETE', body, keys[winner])).toEqual({
      replayed: true,
    });
    expect((await t.store.readAudit()).filter((e) => e.action === 'team.member.end')).toHaveLength(
      1,
    );
    const detail = await t.value(t.admin, `/api/organization/teams/${team.id}`);
    expect(detail.members).toHaveLength(1);
    expect(detail.members[0]).toMatchObject({ from: expectedFrom, to: '2028-02-29' });
    expect((await t.call(t.owner, path, 'DELETE', { effectiveTo: '2028-03-01' })).status).toBe(404);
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
  it('finds all active team member candidates across user pages and excludes inactive accounts', async () => {
    const t = testApp();
    const { manifest } = await t.store.snapshot();
    const users: OrgUser[] = Array.from({ length: 103 }, (_, i) => ({
      id: crypto.randomUUID(),
      githubId: String(2000 + i),
      login: `teamfixture-${i}`,
      name: i === 100 ? 'Unique + name' : 'Duplicate name',
      role: 'USER',
      status: i === 101 ? 'INVITED' : i === 102 ? 'SUSPENDED' : 'ACTIVE',
      authVersion: 1,
      createdAt: t.env.clock.now().toISOString(),
    }));
    manifest.users.push(...users);
    await t.root.commit(
      [{ type: 'write', path: MANIFEST, content: JSON.stringify(manifest) }],
      'seed synthetic candidates',
    );
    const url = '/api/organization/users?status=ACTIVE&limit=51&q=TEAMFIXTURE';
    const expected = users
      .filter((u) => u.status === 'ACTIVE')
      .sort((a, b) => a.id.localeCompare(b.id));
    const first = await t.value(t.admin, url);
    const second = await t.value(t.admin, url + '&offset=50');
    const last = await t.value(t.owner, url + '&offset=100');
    expect(first.map((u: OrgUser) => u.id)).toEqual(expected.slice(0, 51).map((u) => u.id));
    expect(second.map((u: OrgUser) => u.id)).toEqual(expected.slice(50, 101).map((u) => u.id));
    expect(last.map((u: OrgUser) => u.id)).toEqual(expected.slice(100).map((u) => u.id));
    expect(await t.value(t.owner, url + '&offset=150')).toEqual([]);
    const exact = '/api/organization/users?status=ACTIVE&q=' + encodeURIComponent('UNIQUE + NAME');
    expect((await t.value(t.owner, exact)).map((u: OrgUser) => u.id)).toEqual([users[100]?.id]);
    expect((await t.call(t.alice, url)).status).toBe(403);
    expect((await t.call(undefined, url)).status).toBe(401);
  });
  it('filters grant picker roles and suspended accounts before paging while keeping invitations', async () => {
    const t = testApp();
    const { manifest } = await t.store.snapshot();
    const users: OrgUser[] = Array.from({ length: 106 }, (_, i) => ({
      id: crypto.randomUUID(),
      githubId: String(3000 + i),
      login: `grantfixture-${i}`,
      name: i === 104 ? 'Late + invite' : 'Duplicate name',
      role: i < 3 ? 'ADMIN' : 'USER',
      status: i < 5 && i >= 3 ? 'SUSPENDED' : i === 104 ? 'INVITED' : 'ACTIVE',
      authVersion: 1,
      createdAt: t.env.clock.now().toISOString(),
    }));
    manifest.users.push(...users);
    await t.root.commit(
      [{ type: 'write', path: MANIFEST, content: JSON.stringify(manifest) }],
      'seed synthetic grant candidates',
    );
    const url = '/api/organization/users?role=USER&excludeSuspended=true&limit=51&q=GRANTFIXTURE';
    const expected = users
      .filter((u) => u.role === 'USER' && u.status !== 'SUSPENDED')
      .sort((a, b) => a.id.localeCompare(b.id));
    const readIds = async (path: string) =>
      (await t.value(t.owner, path)).map((u: OrgUser) => u.id);
    expect(await readIds(url)).toEqual(expected.slice(0, 51).map((u) => u.id));
    expect(await readIds(url + '&offset=50')).toEqual(expected.slice(50, 101).map((u) => u.id));
    expect(await readIds(url + '&offset=100')).toEqual(expected.slice(100).map((u) => u.id));
    expect(await readIds(url + '&offset=150')).toEqual([]);
    expect(
      await readIds(
        '/api/organization/users?role=USER&excludeSuspended=true&q=' +
          encodeURIComponent('LATE + INVITE'),
      ),
    ).toEqual([users[104]?.id]);
    expect(await readIds(url + '&status=SUSPENDED')).toEqual([]);
    expect(
      await readIds(
        '/api/organization/users?role=USER&excludeSuspended=false&status=SUSPENDED&q=grantfixture',
      ),
    ).toHaveLength(2);
    expect(
      await readIds('/api/organization/users?role=USER&status=SUSPENDED&q=grantfixture'),
    ).toHaveLength(2);
    expect((await t.call(t.owner, '/api/organization/users?excludeSuspended=maybe')).status).toBe(
      400,
    );
    expect((await t.call(t.alice, url)).status).toBe(403);
    expect((await t.call(undefined, url)).status).toBe(401);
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
