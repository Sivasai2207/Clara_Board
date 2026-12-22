import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { fixedEnv } from '../../library/env.js';
import { fail, isClaraError } from '../../library/errors.js';
import { execute } from '../../library/ops/engine.js';
import { projectInit } from '../../library/ops/project.js';
import { ticketCreate } from '../../library/ops/tickets.js';
import { worklogAdd } from '../../library/ops/time.js';
import { activeUser } from '../../library/organization/authz.js';
import { OrgStore } from '../../library/organization/store.js';
import {
  actorId,
  MANIFEST,
  type OrgManifest,
  type OrgUser,
} from '../../library/organization/types.js';
import { memoryStorage } from '../../library/storage/memory.js';
import { CATALOG, type Catalog, projectRoot } from '../../library/storage/workspace.js';
import { statusOf } from '../../server/http.js';
import { orgBoardSession } from '../../server/organization-board.js';
import { credentialActor, registerMcpRoutes } from '../../server/organization-mcp.js';
import { ORG_MCP_INVENTORY } from '../../server/organization-mcp-policy.js';

const origin = 'https://clara.test.invalid';
const account = '/api/account/mcp-credentials';

async function fixture() {
  const env = fixedEnv({ start: '2026-12-21T12:00:00Z', stepMs: 0 });
  const now = env.clock.now().toISOString();
  const person = (name: string, githubId: string, role: OrgUser['role']): OrgUser => ({
    id: randomUUID(),
    githubId,
    login: name,
    name,
    role,
    status: 'ACTIVE',
    authVersion: 1,
    createdAt: now,
  });
  const owner = person('owner', '1', 'OWNER'),
    admin = person('admin', '2', 'ADMIN'),
    alice = person('alice', '3', 'USER'),
    bob = person('bob', '4', 'USER');
  const a = randomUUID(),
    b = randomUUID(),
    p = randomUUID(),
    q = randomUUID();
  const catalog: Catalog = {
    version: 1,
    projects: [
      {
        id: p,
        slug: 'learning',
        name: 'Learning',
        key: 'LEARN',
        archived: false,
        createdAt: now,
        revision: 1,
      },
      {
        id: q,
        slug: 'secret',
        name: 'Secret',
        key: 'SEC',
        archived: false,
        createdAt: now,
        revision: 1,
      },
    ],
    requests: [],
  };
  const manifest: OrgManifest = {
    version: 3,
    id: randomUUID(),
    name: 'Example Org',
    timezone: 'America/New_York',
    ownerId: owner.id,
    users: [owner, admin, alice, bob],
    workspaces: [
      {
        id: a,
        slug: 'education',
        name: 'Education',
        description: '',
        archived: false,
        createdAt: now,
        createdBy: owner.id,
      },
      {
        id: b,
        slug: 'private',
        name: 'Private',
        description: '',
        archived: false,
        createdAt: now,
        createdBy: owner.id,
      },
    ],
    projectWorkspaces: { [p]: a, [q]: b },
    grants: [
      {
        scope: 'project',
        scopeId: p,
        userId: alice.id,
        role: 'MEMBER',
        createdAt: now,
        grantedBy: owner.id,
      },
      {
        scope: 'project',
        scopeId: q,
        userId: bob.id,
        role: 'MEMBER',
        createdAt: now,
        grantedBy: owner.id,
      },
    ],
    teams: [],
    memberships: [],
    credentials: [],
    receipts: {},
    createdAt: now,
  };
  const initial: Record<string, string> = {
    [MANIFEST]: JSON.stringify(manifest),
    [CATALOG]: JSON.stringify(catalog),
  };
  for (const project of catalog.projects) {
    const storage = memoryStorage();
    const session = { storage, env };
    await execute(projectInit, session, actorId(owner), {
      name: project.name,
      key: project.key,
      people: [actorId(owner), actorId(alice), actorId(bob)],
    });
    await execute(ticketCreate, session, actorId(owner), {
      title: project.id === p ? 'Learn algorithms' : 'Secret deployment',
    });
    if (project.id === p)
      await execute(worklogAdd, session, actorId(owner), {
        ticket: 'LEARN-1',
        date: '2026-12-20',
        minutes: 55,
        note: 'PRIVATE TIME NOTE',
        request_id: 'seed-time-01',
      });
    for (const [path, contents] of Object.entries(storage.snapshot()))
      initial[`${projectRoot(project.slug)}/${path}`] = contents;
  }
  const root = memoryStorage(initial);
  const store = new OrgStore(root, env);
  const app = new Hono();
  app.onError((error, c) =>
    c.json(
      { ok: false, error: { code: isClaraError(error) ? error.code : 'INTERNAL' } },
      (isClaraError(error) ? statusOf(error) : 500) as 400,
    ),
  );
  registerMcpRoutes(app, {
    origin,
    env,
    store: async () => store,
    principal: async (req, s) => {
      const id = req.headers.get('x-test-user');
      if (!id) throw fail('NOT_SIGNED_IN', 'Sign in.', 'Test user required.');
      return activeUser(s, id);
    },
    boardSession: orgBoardSession,
  });
  const path = (wid: string, pid: string) => `/api/workspaces/${wid}/projects/${pid}/mcp`;
  const call = (
    route: string,
    actor: OrgUser,
    method = 'GET',
    value?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(origin + route, {
      method,
      headers: { 'x-test-user': actor.id, origin, 'content-type': 'application/json', ...headers },
      ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
    });
  const create = (
    actor: OrgUser,
    projectId = p,
    scopes: string[] = ['tickets:read'],
    expiryDays = 30,
    headers: Record<string, string> = {},
  ) =>
    call(account, actor, 'POST', { label: 'Test agent', projectId, scopes, expiryDays }, headers);
  const issue = async (
    actor: OrgUser = alice,
    projectId = p,
    scopes: string[] = ['tickets:read'],
    expiry = 30,
  ) => {
    const res = await create(actor, projectId, scopes, expiry);
    expect(res.status).toBe(201);
    const { value } = (await res.json()) as {
      value: { credential: { id: string }; token: string; endpoint: string };
    };
    return value;
  };
  const client = async (
    token: string,
    route = path(a, p),
    mode: 'auto' | 'legacy' | { pin: string } = 'auto',
  ) => {
    const t = new StreamableHTTPClientTransport(new URL(origin + route), {
      fetch: async (url, init) => app.fetch(new Request(url, init)),
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    });
    const c = new Client({ name: 'codex-cli', version: '1.0.0' }, { versionNegotiation: { mode } });
    await c.connect(t);
    return c;
  };
  const rpc = (
    token: string,
    route = path(a, p),
    method = 'tools/list',
    params?: unknown,
    extra: Record<string, string> = {},
  ) =>
    app.request(origin + route, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...extra,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params ?? {} }),
    });
  const mutate = async (change: (manifest: OrgManifest, catalog: Catalog) => void) => {
    await store.transact(owner.id, 'test.change', owner.id, undefined, null, (s) => {
      change(s.manifest, s.catalog);
      return { result: null };
    });
  };
  return {
    env,
    root,
    store,
    app,
    owner,
    admin,
    alice,
    bob,
    a,
    b,
    p,
    q,
    path,
    call,
    create,
    issue,
    client,
    rpc,
    mutate,
  };
}

describe('v1.3 project-scoped MCP credentials at the HTTP boundary', () => {
  it('defaults to read scope, shows the one-time secret, stores only its hash and lists own metadata', async () => {
    const f = await fixture();
    const response = await f.call(
      account,
      f.alice,
      'POST',
      { label: 'Default', projectId: f.p },
      { 'idempotency-key': 'mcp-request-01' },
    );
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const { value } = (await response.json()) as {
      value: {
        token: string;
        credential: { id: string; scopes: string[]; expiresAt: string };
        endpoint: string;
      };
    };
    expect(value.token).toMatch(/^clara_[\w-]+\.[\w-]{43}$/);
    expect(value.credential.scopes).toEqual(['tickets:read']);
    expect(value.credential.expiresAt).toBe('2027-01-20T12:00:00.000Z');
    expect(value.endpoint).toBe(f.path(f.a, f.p));
    const contents = JSON.stringify(f.root.snapshot());
    expect(contents).not.toContain(value.token);
    expect(f.root.snapshot()[MANIFEST]).toContain('"digest"');
    const list = (await (await f.call(account, f.alice)).json()) as { value: unknown[] };
    expect(list.value).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain('digest');
    expect(JSON.stringify(list)).not.toContain(value.token);
    expect(
      ((await (await f.call(account, f.bob)).json()) as { value: unknown[] }).value,
    ).toHaveLength(0);
    const duplicate = await f.call(
      account,
      f.alice,
      'POST',
      { label: 'Default', projectId: f.p },
      { 'idempotency-key': 'mcp-request-01' },
    );
    expect(duplicate.status).toBe(409);
    expect(await duplicate.text()).not.toContain(value.token);
    expect((await f.store.snapshot()).manifest.credentials).toHaveLength(1);
    const different = await f.call(
      account,
      f.alice,
      'POST',
      { label: 'Different', projectId: f.p },
      { 'idempotency-key': 'mcp-request-01' },
    );
    expect(different.status).toBe(409);
    expect(
      (await f.store.readAudit()).some((event) => event.action === 'mcp.credential.create'),
    ).toBe(true);
  });
  it('rejects another project, arbitrary credential scopes and invalid expiry', async () => {
    const f = await fixture();
    expect((await f.create(f.alice, f.q)).status).toBe(404);
    expect((await f.create(f.alice, f.p, ['time:read:own'])).status).toBe(400);
    expect((await f.create(f.alice, f.p, ['admin'])).status).toBe(400);
    expect((await f.create(f.alice, f.p, ['tickets:read'], 91)).status).toBe(400);
    expect((await f.create(f.alice, f.p, ['tickets:read'], 0)).status).toBe(400);
    expect((await f.create(f.alice, f.p, ['tickets:read', 'tickets:read'])).status).toBe(400);
  });
  it('uses the actual MCP client SDK for initialize/list/read; no time, actor, resource or write leakage', async () => {
    const f = await fixture(),
      issued = await f.issue(),
      c = await f.client(issued.token);
    const tools = await c.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      'clara_get',
      'clara_list',
      'clara_next',
      'clara_project',
      'clara_sprint',
    ]);
    expect(JSON.stringify(tools)).not.toContain('"actor"');
    expect(JSON.stringify(tools)).not.toContain('"time"');
    const result = await c.callTool({ name: 'clara_list', arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).toContain('Learn algorithms');
    expect(JSON.stringify(result)).not.toContain('Secret deployment');
    const summary = await c.callTool({ name: 'clara_project', arguments: {} });
    expect(JSON.stringify(summary)).toContain('Learning');
    const bad = await c.callTool({ name: 'clara_project', arguments: { time: true } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad)).not.toContain('PRIVATE TIME NOTE');
    const actor = await c.callTool({ name: 'clara_list', arguments: { actor: 'owner' } });
    expect(actor.isError).toBe(true);
    const before = f.root.snapshot();
    const denied = await f.rpc(issued.token, issued.endpoint, 'tools/call', {
      name: 'clara_create',
      arguments: { title: 'Unauthorized' },
    });
    expect(await denied.text()).toMatch(/error|isError/i);
    expect(f.root.snapshot()).toEqual(before);
    const resources = await f.rpc(issued.token, issued.endpoint, 'resources/read', {
      uri: 'clara://ticket/LEARN-1',
    });
    expect(resources.status).toBe(400);
    expect((await f.store.readAudit()).some((e) => e.action === 'mcp.tool.read:clara_list')).toBe(
      true,
    );
    await c.close();
  });
  it('write and comment scope authorize only safe project tools and preserve fixed agent identity', async () => {
    const f = await fixture(),
      issued = await f.issue(f.alice, f.p, ['tickets:read', 'tickets:write', 'comments:write']),
      c = await f.client(issued.token);
    expect((await c.listTools()).tools.map((t) => t.name)).toContain('clara_create');
    const made = await c.callTool({ name: 'clara_create', arguments: { title: 'Agent practice' } });
    expect(made.isError).not.toBe(true);
    expect(JSON.stringify(made)).toContain('LEARN-2');
    const update = await c.callTool({
      name: 'clara_update',
      arguments: { id: 'LEARN-2', title: 'Updated practice' },
    });
    expect(update.isError).not.toBe(true);
    const comment = await c.callTool({
      name: 'clara_comment',
      arguments: { id: 'LEARN-2', text: 'Scoped comment' },
    });
    expect(comment.isError).not.toBe(true);
    for (const [name, args] of [
      ['clara_create', { title: 'Bad', assignee: 'gh-4' }],
      ['clara_create', { title: 'Bad', status: 'todo' }],
      ['clara_create', { title: 'Bad', actor: 'owner' }],
      ['clara_update', { id: 'SEC-1', title: 'Bad' }],
      ['clara_update', { id: 'LEARN-2', branch: 'bad' }],
    ] as const) {
      const result = await c.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
    }
    expect((await c.listTools()).tools.map((t) => t.name)).not.toContain('clara_review');
    expect((await c.listTools()).tools.map((t) => t.name)).not.toContain('clara_brain');
    expect((await c.listTools()).tools.map((t) => t.name)).not.toContain('clara_schedule');
    const files = f.root.snapshot();
    expect(files[`${projectRoot('learning')}/tickets/LEARN-2.md`]).toContain('Updated practice');
    expect(files[`${projectRoot('learning')}/tickets/LEARN-2.md`]).toContain('status: backlog');
    expect(JSON.stringify(files)).toContain(credentialActor(issued.credential.id));
    expect(files[`${projectRoot('secret')}/tickets/SEC-1.md`]).toContain('Secret deployment');
    expect(
      (await f.store.readAudit()).some(
        (e) => e.action === 'mcp.board.write' && e.detail === issued.credential.id,
      ),
    ).toBe(true);
    await c.close();
  });
  it('a comments-only credential cannot read or edit the board', async () => {
    const f = await fixture(),
      issued = await f.issue(f.alice, f.p, ['comments:write']),
      c = await f.client(issued.token);
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['clara_comment']);
    expect(
      (
        await c.callTool({
          name: 'clara_comment',
          arguments: { id: 'LEARN-1', text: 'Scoped comment' },
        })
      ).isError,
    ).not.toBe(true);
    const unauthorized = await f.rpc(issued.token, issued.endpoint, 'tools/call', {
      name: 'clara_get',
      arguments: { id: 'LEARN-1' },
    });
    expect(await unauthorized.text()).toMatch(/error|isError/i);
    await c.close();
  });
  it('rejects wrong project/workspace, tampered token, broad PAT, foreign origin and transport subscriptions', async () => {
    const f = await fixture(),
      issued = await f.issue();
    expect((await f.rpc(issued.token, f.path(f.b, f.q))).status).toBe(404);
    expect((await f.rpc(issued.token, f.path(f.b, f.p))).status).toBe(404);
    expect(
      (
        await f.rpc(
          issued.token.slice(0, -3) +
            (issued.token.at(-3) === 'A' ? 'B' : 'A') +
            issued.token.slice(-2),
        )
      ).status,
    ).toBe(401);
    expect((await f.rpc('github_pat_not_allowed')).status).toBe(401);
    expect(
      (
        await f.rpc(
          issued.token,
          issued.endpoint,
          'tools/list',
          {},
          { origin: 'https://evil.invalid' },
        )
      ).status,
    ).toBe(403);
    expect((await f.rpc(issued.token, issued.endpoint, 'subscriptions/listen')).status).toBe(400);
    expect(
      (
        await f.app.request(origin + issued.endpoint, {
          method: 'GET',
          headers: { authorization: `Bearer ${issued.token}` },
        })
      ).status,
    ).toBe(405);
  });
  it('rejects a valid token immediately after revoke, removal, suspension, archive or expiry', async () => {
    for (const revoke of [
      'self',
      'removed',
      'suspended',
      'archived-project',
      'archived-workspace',
      'expired',
    ]) {
      const f = await fixture(),
        issued = await f.issue(f.alice, f.p, ['tickets:read'], 1);
      expect((await f.rpc(issued.token)).status).toBe(200);
      switch (revoke) {
        case 'self':
          expect(
            (await f.call(`${account}/${issued.credential.id}`, f.alice, 'DELETE')).status,
          ).toBe(200);
          break;
        case 'removed':
          await f.mutate((m) => {
            m.grants = [];
          });
          break;
        case 'suspended':
          await f.mutate((m) => {
            const found = m.users.find((u) => u.id === f.alice.id);
            if (!found) throw Error('missing fixture user');
            found.status = 'SUSPENDED';
          });
          break;
        case 'archived-project':
          await f.mutate((_m, c) => {
            const found = c.projects[0];
            if (!found) throw Error('missing fixture project');
            found.archived = true;
          });
          break;
        case 'archived-workspace':
          await f.mutate((m) => {
            const found = m.workspaces[0];
            if (!found) throw Error('missing fixture workspace');
            found.archived = true;
          });
          break;
        case 'expired':
          f.env.advance(24 * 60 * 60 * 1000);
          break;
      }
      expect([401, 404]).toContain((await f.rpc(issued.token)).status);
    }
  });
  it('organization admins can manage peer and member credentials, but not owner credentials', async () => {
    const f = await fixture(),
      member = await f.issue(f.alice),
      admin = await f.issue(f.admin),
      protectedCredential = await f.issue(f.owner);
    const revoke = (by: OrgUser, who: OrgUser, id: string) =>
      f.call(`/api/organization/users/${who.id}/mcp-credentials/${id}/revoke`, by, 'POST');
    const list = (by: OrgUser, target: OrgUser) =>
      f.call(`/api/organization/users/${target.id}/mcp-credentials`, by);
    expect((await list(f.owner, f.admin)).status).toBe(200);
    expect((await list(f.admin, f.alice)).status).toBe(200);
    expect((await list(f.alice, f.alice)).status).toBe(404);
    expect((await list(f.bob, f.alice)).status).toBe(404);
    expect((await revoke(f.alice, f.alice, member.credential.id)).status).toBe(404);
    expect((await revoke(f.bob, f.alice, member.credential.id)).status).toBe(404);
    expect((await f.call(`${account}/${member.credential.id}`, f.bob, 'DELETE')).status).toBe(404);
    expect((await revoke(f.admin, f.alice, member.credential.id)).status).toBe(200);
    expect((await revoke(f.alice, f.admin, admin.credential.id)).status).toBe(404);
    expect((await list(f.admin, f.owner)).status).toBe(404);
    expect((await revoke(f.admin, f.owner, protectedCredential.credential.id)).status).toBe(404);
    expect((await f.rpc(protectedCredential.token)).status).toBe(200);
    await f.mutate((manifest) => {
      const peer = manifest.users.find((user) => user.id === f.bob.id);
      if (!peer) throw Error('missing peer fixture');
      peer.role = 'ADMIN';
    });
    expect((await list(f.bob, f.admin)).status).toBe(200);
    expect((await revoke(f.bob, f.admin, admin.credential.id)).status).toBe(200);
    expect((await f.rpc(admin.token)).status).toBe(401);
    expect(
      (await f.call(`${account}/${protectedCredential.credential.id}`, f.owner, 'DELETE')).status,
    ).toBe(200);
  });
  it('direct calls to every omitted legacy tool are rejected, even with every offered write scope', async () => {
    const f = await fixture(),
      issued = await f.issue(f.alice, f.p, ['tickets:read', 'tickets:write', 'comments:write']);
    const denied = ORG_MCP_INVENTORY.filter((item) => item.requiredScope === null);
    expect(denied.length).toBeGreaterThanOrEqual(12);
    const before = f.root.snapshot();
    for (const item of denied) {
      const response = await f.rpc(issued.token, issued.endpoint, 'tools/call', {
        name: item.tool,
        arguments: { id: 'LEARN-1', actor: 'owner' },
      });
      expect(await response.text()).toMatch(/error|isError/i);
    }
    expect(f.root.snapshot()).toEqual(before);
  });
  it('promotion never widens an existing project credential; downgrade removes inherited access', async () => {
    const f = await fixture(),
      member = await f.issue(),
      admin = await f.issue(f.admin, f.q);
    await f.mutate((m) => {
      const user = m.users.find((u) => u.id === f.alice.id),
        administrator = m.users.find((u) => u.id === f.admin.id);
      if (!user || !administrator) throw Error('missing fixture accounts');
      user.role = 'ADMIN';
      administrator.role = 'USER';
    });
    expect((await f.rpc(member.token, f.path(f.b, f.q))).status).toBe(404);
    expect((await f.rpc(member.token)).status).toBe(200);
    expect((await f.rpc(admin.token, f.path(f.b, f.q))).status).toBe(404);
  });
  it('supports both modern and legacy protocol discovery without enabling subscriptions', async () => {
    const f = await fixture(),
      issued = await f.issue();
    const modern = await f.client(issued.token, issued.endpoint, { pin: '2026-07-28' });
    expect(modern.getProtocolEra()).toBe('modern');
    expect(modern.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    expect(JSON.stringify(await modern.callTool({ name: 'clara_list', arguments: {} }))).toContain(
      'Learn algorithms',
    );
    await modern.close();
    const legacy = await f.client(issued.token, issued.endpoint, 'legacy');
    expect(legacy.getProtocolEra()).toBe('legacy');
    expect(
      JSON.stringify(await legacy.callTool({ name: 'clara_get', arguments: { id: 'LEARN-1' } })),
    ).toContain('Learn algorithms');
    await legacy.close();
  });
  it('does not release a read result when credential revocation wins before final audit', async () => {
    const f = await fixture(),
      issued = await f.issue(),
      c = await f.client(issued.token);
    const transact = f.store.transact.bind(f.store);
    f.store.transact = async (...args: Parameters<OrgStore['transact']>) => {
      if (args[1].startsWith('mcp.tool.read:')) {
        await transact(f.owner.id, 'test.revoke', issued.credential.id, undefined, null, (s) => {
          const item = s.manifest.credentials.find((v) => v.id === issued.credential.id);
          if (!item) throw Error('missing credential');
          item.revokedAt = f.env.clock.now().toISOString();
          return { result: null };
        });
      }
      return transact(...args);
    };
    const response = await c.callTool({ name: 'clara_list', arguments: {} });
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain('Learn algorithms');
    await c.close();
    expect((await f.rpc(issued.token)).status).toBe(401);
  });
  it('refuses a board write from a previously authorized snapshot after revoke commits', async () => {
    const f = await fixture(),
      issued = await f.issue(f.alice, f.p, ['tickets:write']);
    const snapshot = await f.store.snapshot();
    const session = orgBoardSession(f.store, snapshot, f.alice, f.p, {
      credentialId: issued.credential.id,
    });
    await f.call(`${account}/${issued.credential.id}`, f.alice, 'DELETE');
    await expect(
      execute(ticketCreate, session, credentialActor(issued.credential.id), {
        title: 'Stale write',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(JSON.stringify(f.root.snapshot())).not.toContain('Stale write');
  });
  it('session revocation wins against a concurrent token creation attempt', async () => {
    const f = await fixture();
    const transact = f.store.transact.bind(f.store);
    f.store.transact = async (...args: Parameters<OrgStore['transact']>) => {
      if (args[1] === 'mcp.credential.create') {
        await transact(f.owner.id, 'test.session.revoke', f.alice.id, undefined, null, (s) => {
          const item = s.manifest.users.find((v) => v.id === f.alice.id);
          if (!item) throw Error('missing user');
          item.authVersion += 1;
          return { result: null };
        });
      }
      return transact(...args);
    };
    const response = await f.create(f.alice);
    expect(response.status).toBe(401);
    expect((await f.store.snapshot()).manifest.credentials).toHaveLength(0);
  });
  it('paginates authorized credential metadata without disclosing another account cursor', async () => {
    const f = await fixture();
    await f.issue();
    await f.issue();
    await f.issue();
    const b = await f.issue(f.bob, f.q);
    const page = (await (await f.call(`${account}?limit=2`, f.alice)).json()) as {
      value: { id: string }[];
      nextCursor: string;
    };
    expect(page.value).toHaveLength(2);
    expect(page.nextCursor).toBe(page.value[1]?.id);
    const second = (await (
      await f.call(`${account}?limit=2&cursor=${page.nextCursor}`, f.alice)
    ).json()) as { value: { id: string }[]; nextCursor?: string };
    expect(second.value).toHaveLength(1);
    expect(second.nextCursor).toBeUndefined();
    expect((await f.call(`${account}?cursor=${b.credential.id}`, f.alice)).status).toBe(400);
  });
  it('bounds per-user issuance and per-credential calls', async () => {
    const f = await fixture();
    let token = '';
    for (let i = 0; i < 5; i++) token = (await f.issue()).token;
    expect((await f.create(f.alice)).status).toBe(429);
    for (let i = 0; i < 60; i++) expect((await f.rpc(token)).status).toBe(200);
    expect((await f.rpc(token)).status).toBe(429);
    f.env.advance(60_000);
    expect((await f.rpc(token)).status).toBe(200);
  });
});
