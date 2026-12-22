import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Built handler.
import { hostedHandler } from '../../dist/hosted.js';
import { OPERATIONS } from '../../library/ops/registry.js';
import { fakeOrganizationGitHub } from '../helpers/fake-organization-github.js';

const origin = 'https://clara.example.invalid';
describe('v1.3 organization through actual bundled hosted handler', () => {
  it('authenticates via identity-only OAuth, creates isolated workspaces, grants, records hours, scopes MCP and rejects revoked access', async () => {
    const f = fakeOrganizationGitHub(origin);
    const make = () => hostedHandler(f.env, { fetch: f.fetcher });
    let h = make();
    const request = (
      path: string,
      cookie = '',
      method = 'GET',
      body?: unknown,
      extra: Record<string, string> = {},
    ) =>
      h(
        new Request(origin + path, {
          method,
          headers: {
            cookie,
            origin,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
            ...extra,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );
    const signIn = async (login: string) => {
      const start = await request('/api/auth/login');
      const link = new URL(start.headers.get('location') ?? '');
      expect(link.searchParams.get('scope')).toBe('');
      expect(link.searchParams.get('code_challenge_method')).toBe('S256');
      const code = crypto.randomUUID();
      f.github.oauth.codes.set(code, f.humans.get(login)?.token ?? '');
      return request(
        '/api/auth/callback?code=' + code + '&state=' + link.searchParams.get('state'),
        (start.headers.get('set-cookie') ?? '').split(';')[0],
      );
    };
    const cookie = (r: Response) =>
      (r.headers.getSetCookie().find((x: string) => x.startsWith('__Host-clara-org=')) ?? '').split(
        ';',
      )[0] ?? '';
    const value = async (r: Response) => {
      const b = await r.json();
      expect(r.status, JSON.stringify(b)).toBeLessThan(300);
      expect(b.ok).toBe(true);
      return b.value;
    };
    const op = (who: string, slug: string, name: string, body: unknown = {}) =>
      request('/api/ops/' + name, who, 'POST', body, { 'x-clara-project': slug });
    const start = await request('/api/me');
    expect(start.status).toBe(401);
    expect(start.headers.get('x-clara-organization')).toBe('1');
    const callbacks = await Promise.all([signIn('outsider'), signIn('outsider')]);
    expect(callbacks.map((r: Response) => r.status)).toEqual([302, 302]);
    const newcomer = cookie(callbacks[0]);
    const duplicate = cookie(callbacks[1]);
    const initialIdentity = await value(await request('/api/me', newcomer));
    expect(initialIdentity).toMatchObject({
      user: { role: 'USER', status: 'ACTIVE' },
      admin: false,
    });
    expect((await value(await request('/api/me', duplicate))).user.id).toBe(
      initialIdentity.user.id,
    );
    expect(await value(await request('/api/workspaces', newcomer))).toEqual([]);
    expect((await request('/api/organization/users', newcomer)).status).toBe(403);
    expect((await request('/api/auth/complete-onboarding', newcomer, 'POST')).status).toBe(401);
    const owner = cookie(await signIn('owner')),
      alice = cookie(await signIn('alice')),
      bob = cookie(await signIn('bob')),
      admin = cookie(await signIn('admin')),
      chen = cookie(await signIn('chen'));
    expect([owner, alice, bob, admin, chen].every(Boolean)).toBe(true);
    expect((await value(await request('/api/me', owner))).admin).toBe(true);
    expect(await value(await request('/api/workspaces', chen))).toEqual([]);
    expect((await request('/api/organization/users', alice)).status).toBe(403);
    expect((await request('/api/workspaces', alice, 'POST', { name: 'Forbidden' })).status).toBe(
      403,
    );
    expect(
      (
        await request(
          '/api/workspaces',
          owner,
          'POST',
          { name: 'Cross site' },
          { origin: 'https://evil.invalid' },
        )
      ).status,
    ).toBe(403);
    const learning = await value(
      await request('/api/workspaces', owner, 'POST', { name: 'Learning', description: '' }),
    );
    const personal = await value(
      await request('/api/workspaces', admin, 'POST', { name: 'Personal', description: '' }),
    );
    const p = await value(
      await request('/api/workspaces/' + learning.id + '/projects', owner, 'POST', {
        name: 'AI Engineer',
        key: 'AI',
        timezone: 'America/New_York',
      }),
    );
    const q = await value(
      await request('/api/workspaces/' + personal.id + '/projects', admin, 'POST', {
        name: 'Maya',
        key: 'AI',
      }),
    );
    const listed = await value(await request('/api/organization/users?q=outsider', owner));
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: initialIdentity.user.id,
      role: 'USER',
      status: 'ACTIVE',
      projectCount: 0,
    });
    const history = await value(await request('/api/organization/account/login-history', newcomer));
    expect(history.entries).toEqual([
      { at: expect.any(String), action: 'session.login' },
      { at: expect.any(String), action: 'session.login' },
    ]);
    const pResource = '/api/workspaces/' + learning.id + '/projects/' + p.id;
    const qResource = '/api/workspaces/' + personal.id + '/projects/' + q.id;
    expect((await request(pResource, newcomer)).status).toBe(404);
    expect((await request(qResource, newcomer)).status).toBe(404);
    expect((await op(newcomer, p.slug, 'board.get')).status).toBe(404);
    expect(
      (
        await request('/api/account/mcp-credentials', newcomer, 'POST', {
          projectId: p.id,
          label: 'Unassigned user',
          scopes: ['tickets:read'],
        })
      ).status,
    ).toBe(404);
    await value(
      await request(pResource + '/members/' + listed[0].id, owner, 'PUT', { role: 'MEMBER' }),
    );
    expect(
      (await value(await request('/api/workspaces', newcomer))).map((w: { id: string }) => w.id),
    ).toEqual([learning.id]);
    expect(
      (await value(await request('/api/workspaces/' + learning.id + '/projects', newcomer))).map(
        (project: { id: string }) => project.id,
      ),
    ).toEqual([p.id]);
    expect((await request(qResource, newcomer)).status).toBe(404);
    const hidden = await request('/api/workspaces/' + personal.id, newcomer);
    const missing = await request('/api/workspaces/' + crypto.randomUUID(), newcomer);
    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(404);
    const hiddenBody = await hidden.json();
    expect(hiddenBody.error.message).toBe((await missing.json()).error.message);
    expect(JSON.stringify(hiddenBody)).not.toContain('Personal');
    expect(await value(await request('/api/organization/account/login-history', owner))).toEqual({
      entries: [{ at: expect.any(String), action: 'session.login' }],
    });
    const purl = '/api/workspaces/' + learning.id + '/projects/' + p.id;
    const qurl = '/api/workspaces/' + personal.id + '/projects/' + q.id;
    expect((await request(purl, alice)).status).toBe(404);
    await value(await request(purl + '/members/' + f.aliceId, owner, 'PUT', { role: 'MEMBER' }));
    await value(await request(qurl + '/members/' + f.bobId, owner, 'PUT', { role: 'MEMBER' }));
    expect(
      (await value(await request('/api/workspaces', alice))).map((w: { id: string }) => w.id),
    ).toEqual([learning.id]);
    expect((await request(qurl, alice)).status).toBe(404);
    expect((await request(purl + '/member-candidates?login=bob', alice)).status).toBe(403);
    expect(
      (await request('/api/organization/users/' + f.adminId, admin, 'PATCH', { role: 'USER' }))
        .status,
    ).toBe(403);
    expect((await op(alice, q.slug, 'board.get')).status).toBe(404);
    const deniedOps = OPERATIONS.filter((o) => o.doors.includes('rest'));
    for (const operation of deniedOps)
      expect((await op(alice, q.slug, operation.name)).status, operation.name).toBe(404);
    expect(
      (await request('/api/events', alice, 'GET', undefined, { 'x-clara-project': q.slug })).status,
    ).toBe(404);
    expect(
      (
        await request('/api/attachments/AI-1/picture.png', alice, 'GET', undefined, {
          'x-clara-project': q.slug,
        })
      ).status,
    ).toBe(404);
    expect(
      (await request('/api/workspaces/' + learning.id + '/projects/' + q.id, alice)).status,
    ).toBe(404);
    expect(
      (await request(qurl + '/effort/export?start=2026-10-01&end=2026-10-31', alice)).status,
    ).toBe(404);

    expect(
      (await op(alice, p.slug, 'ticket.create', { title: 'Test assigned', assignee: 'gh.104' }))
        .status,
    ).toBe(403);
    await value(
      await op(alice, p.slug, 'ticket.create', { title: 'Python task', assignee: 'gh.103' }),
    );
    await value(await op(bob, q.slug, 'ticket.create', { title: 'Maya task', assignee: 'gh.104' }));
    expect(
      (await value(await op(alice, p.slug, 'board.get'))).tickets.map(
        (t: { title: string }) => t.title,
      ),
    ).toEqual(['Python task']);
    expect(
      (await op(alice, p.slug, 'config.set', { key: 'people', value: ['gh.104'] })).status,
    ).toBe(403);
    await value(
      await op(alice, p.slug, 'worklog.add', {
        ticket: 'AI-1',
        date: '2026-10-01',
        minutes: 360,
        note: 'Private Alice note',
        request_id: 'alices-log-001',
      }),
    );
    await value(
      await op(owner, p.slug, 'worklog.add', {
        ticket: 'AI-1',
        date: '2026-10-01',
        minutes: 30,
        note: 'Private owner note',
        request_id: 'owners-log-001',
      }),
    );
    const my = await value(await op(alice, p.slug, 'time.report'));
    expect(my.logs.map((l: { minutes: number }) => l.minutes)).toEqual([360]);
    const activity = await value(await op(alice, p.slug, 'activity.list'));
    expect(JSON.stringify(activity)).not.toMatch(/Private owner note|Private Alice note/);
    expect((await request('/api/organization/effort', alice)).status).toBe(403);
    const report = await value(
      await request(purl + '/effort?start=2026-10-01&end=2026-10-31', alice),
    );
    expect(JSON.stringify(report)).not.toContain('Private owner note');
    expect((await request('/api/projects/' + p.slug + '/mcp', alice, 'POST', {})).status).toBe(404);
    const made = await value(
      await request('/api/account/mcp-credentials', alice, 'POST', {
        projectId: p.id,
        label: 'Test client',
        scopes: ['tickets:read', 'tickets:write'],
      }),
    );
    expect(made.token).toMatch(/^clara_/);
    expect(JSON.stringify(f.github.files(f.repo))).not.toContain(made.token);
    const transport = new StreamableHTTPClientTransport(new URL(origin + purl + '/mcp'), {
      fetch: async (url, init) => h(new Request(url, init)),
      requestInit: { headers: { authorization: 'Bearer ' + made.token } },
    });
    const client = new Client(
      { name: 'test-client', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } },
    );
    await client.connect(transport);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain('clara_create');
    expect(tools.tools.map((t) => t.name)).not.toContain('clara_config');
    const ticket = await client.callTool({
      name: 'clara_create',
      arguments: { title: 'Agent fixture' },
    });
    expect(ticket.isError, JSON.stringify(ticket.content)).not.toBe(true);
    const bad = await request(
      qurl + '/mcp',
      '',
      'POST',
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { authorization: 'Bearer ' + made.token, accept: 'application/json, text/event-stream' },
    );
    expect(bad.status).toBe(404);
    await value(await request(purl + '/members/' + f.aliceId, owner, 'DELETE'));
    expect((await op(alice, p.slug, 'board.get')).status).toBe(404);
    await expect(client.listTools()).rejects.toThrow();
    await client.close();
    h = make();
    expect((await value(await request('/api/workspaces', alice))).length).toBe(0);
    expect((await value(await request('/api/workspaces', owner))).length).toBe(2);
    expect(
      f.history.filter((x) => x.path.startsWith('/repos/')).every((x) => x.kind === 'installation'),
    ).toBe(true);
    const audit = await value(await request('/api/organization/audit', owner));
    expect(audit.length).toBeGreaterThan(10);
    expect(JSON.stringify(audit)).not.toContain(made.token);
    await value(
      await request('/api/organization/users', owner, 'POST', {
        githubLogin: 'dana',
        role: 'USER',
        projectIds: [p.id],
      }),
    );
    const invitedSession = cookie(await signIn('dana'));
    expect(invitedSession).not.toBe('');
    expect((await request(pResource, invitedSession)).status).toBe(200);
    expect(
      await value(await request('/api/organization/account/login-history', invitedSession)),
    ).toEqual({
      entries: [{ at: expect.any(String), action: 'invitation.accept' }],
    });
    await value(
      await request('/api/organization/users/' + listed[0].id, owner, 'PATCH', {
        status: 'SUSPENDED',
      }),
    );
    expect((await signIn('outsider')).status).toBe(403);
    expect((await request('/api/workspaces', newcomer)).status).toBe(403);
    const suspended = await value(await request('/api/organization/users?q=outsider', owner));
    expect(suspended).toHaveLength(1);
    expect(suspended[0]).toMatchObject({ id: listed[0].id, status: 'SUSPENDED' });
    const logout = await request('/api/auth/logout', owner, 'POST', {});
    expect(logout.status).toBe(303);
    expect((await request('/api/me', owner)).status).toBe(401);
  }, 60_000);
});

describe('organization deployment and authentication guardrails', () => {
  it('rejects mismatched repository IDs, malformed OAuth states, cookies, and provider failures', async () => {
    const f = fakeOrganizationGitHub(origin);
    const make = (extra: Record<string, string> = {}, fetch = f.fetcher) =>
      hostedHandler({ ...f.env, ...extra }, { fetch });
    const query = (
      h: ReturnType<typeof make>,
      path: string,
      headers: Record<string, string> = {},
    ) => h(new Request(origin + path, { headers }));
    const wrong = make({ CLARA_REPO_ID: '4343' });
    expect((await query(wrong, '/api/me')).status).toBe(503);
    const badPreview = make({
      VERCEL_ENV: 'preview',
      CLARA_PREVIEW_REPO: f.repo,
      CLARA_PREVIEW_REPO_ID: '4343',
    });
    expect((await query(badPreview, '/api/me')).status).toBe(503);
    expect((await query(make({ CLARA_PUBLIC_READ: 'true' }), '/api/me')).status).toBe(503);
    const h = make(),
      start = await query(
        h,
        '/api/auth/login?return=' + encodeURIComponent('https://evil.invalid'),
      );
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state');
    const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    f.github.oauth.codes.set('safe-return', f.humans.get('owner')?.token ?? '');
    expect(
      (await query(h, '/api/auth/callback?state=bad&code=safe-return', { cookie })).status,
    ).toBe(400);
    const res = await query(h, '/api/auth/callback?state=' + state + '&code=safe-return', {
      cookie,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/#/workspaces');
    const signed =
      res.headers
        .getSetCookie()
        .find((x: string) => x.startsWith('__Host-clara-org='))
        ?.split(';')[0] ?? '';
    expect((await query(h, '/api/me', { cookie: signed + 'tamper' })).status).toBe(401);
    const offline = make({}, async () => {
      throw Error('provider offline');
    });
    const r = await query(offline, '/api/me', { cookie: signed });
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain(f.repo);
    const legacy = hostedHandler(
      { ...f.env, CLARA_MODE: 'workspace', CLARA_ALLOWED_GITHUB_USERS: 'owner' },
      { fetch: f.fetcher },
    );
    const legacyReq = await legacy(
      new Request(origin + '/api/workspace', { headers: { cookie: signed } }),
    );
    expect(legacyReq.status).toBe(401);
  });
});
