import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Built package.
import { hostedHandler } from '../../dist/hosted.js';
import { fakeGitHub } from '../helpers/fake-github.js';

const origin = 'https://clara.example.invalid';
const repo = 'owner/Clara_Data';
const github = fakeGitHub();
github.repo(repo, { 'README.md': 'Fictional test data' }, { private: true });
const owner = github.user({ login: 'owner', id: 1, read: [], write: [repo] });
const stranger = github.user({ login: 'stranger', id: 2, read: [], write: [repo] });
const env = {
  CLARA_REPO: repo,
  CLARA_MODE: 'workspace',
  CLARA_ALLOWED_GITHUB_USERS: 'owner',
  CLARA_URL: origin,
  GITHUB_CLIENT_ID: github.oauth.clientId,
  GITHUB_CLIENT_SECRET: github.oauth.clientSecret,
  CLARA_SECRET: 'test-only-'.repeat(6),
};
const make = () => hostedHandler(env, { fetch: github.fetch });
const req = (path: string, init?: RequestInit) => new Request(origin + path, init);
async function signIn(handler: ReturnType<typeof make>, user: typeof owner, code: string) {
  const login = await handler(req('/api/auth/login'));
  const state = new URL(login.headers.get('location') || '').searchParams.get('state');
  github.oauth.codes.set(code, user);
  return handler(
    req('/api/auth/callback?code=' + code + '&state=' + state, {
      headers: { cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '' },
    }),
  );
}
function cookie(r: Response) {
  return (
    (r.headers.getSetCookie().find((s) => s.startsWith('__Host-clara=')) ?? '').split(';')[0] ?? ''
  );
}
describe('v1.2 hosted workspace through bundled handler', () => {
  it('initializes, creates isolated projects atomically, allows scoped time and archive lifecycle', async () => {
    const h = make();
    expect((await h(req('/api/workspace'))).status).toBe(401);
    expect((await signIn(h, stranger, 'stranger')).status).toBe(403);
    const signed = cookie(await signIn(h, owner, 'owner'));
    expect(signed).not.toBe('');
    const headers = { cookie: signed, origin, 'content-type': 'application/json' };
    const workspace = (action: string, input: object, handler = h, extra = {}) =>
      handler(
        req('/api/workspace', {
          method: 'POST',
          headers: { ...headers, ...extra },
          body: JSON.stringify({ action, input }),
        }),
      );
    const post = (slug: string, name: string, body: object, handler = h) =>
      handler(
        req('/api/ops/' + name, {
          method: 'POST',
          headers: { ...headers, 'x-clara-project': slug },
          body: JSON.stringify(body),
        }),
      );
    const list = async (handler = h) =>
      (await (await handler(req('/api/workspace', { headers }))).json()).value;
    expect((await list()).initialized).toBe(false);
    expect((await workspace('initialize', {}, h, { origin: 'https://evil.invalid' })).status).toBe(
      403,
    );
    expect((await workspace('initialize', {})).status).toBe(200);
    const ai = {
      name: 'AI Engineer Preparation',
      key: 'AIENG',
      timezone: 'America/New_York',
      request_id: 'create-ai-001',
    };
    const maya = {
      name: 'Maya AI',
      key: 'MAYA',
      timezone: 'America/New_York',
      request_id: 'create-maya-001',
    };
    const fresh = make();
    const both = await Promise.all([workspace('create', ai), workspace('create', maya, fresh)]);
    expect(both.map((r: Response) => r.status)).toEqual([200, 200]);
    expect((await workspace('create', ai)).status).toBe(200);
    expect((await workspace('create', { ...ai, name: 'Different' })).status).not.toBe(200);
    expect((await list(fresh)).projects).toHaveLength(2);
    const duplicate = { name: 'Duplicate key attempt', key: 'SAME', request_id: 'duplicate-001' };
    const races = await Promise.all([
      workspace('create', duplicate),
      workspace('create', { ...duplicate, request_id: 'duplicate-002' }, fresh),
    ]);
    expect(races.filter((r: Response) => r.ok)).toHaveLength(1);
    expect((await list()).projects).toHaveLength(3);
    const reader = github.user({ login: 'owner', id: 1, read: [repo], write: [] });
    const readCookie = cookie(await signIn(h, reader, 'reader-owner'));
    expect(readCookie).not.toBe('');
    expect((await h(req('/api/workspace', { headers: { cookie: readCookie } }))).status).toBe(200);
    expect(
      (
        await workspace(
          'create',
          { name: 'Forbidden', key: 'NOPE', request_id: 'forbidden-001' },
          h,
          { cookie: readCookie },
        )
      ).status,
    ).toBe(403);
    const a = 'ai-engineer-preparation',
      b = 'maya-ai';
    expect((await post('', 'time.report', {})).status).not.toBe(200);
    for (const invalid of ['../maya-ai', '%2e%2e', 'missing'])
      expect((await post(invalid, 'time.report', {})).status).not.toBe(200);
    expect(
      (await post(a, 'ticket.create', { title: 'Python fixture', estimate_minutes: 360 })).status,
    ).toBe(200);
    expect(
      (await post(b, 'ticket.create', { title: 'Maya fixture', estimate_minutes: 120 })).status,
    ).toBe(200);
    expect(
      (
        await post(a, 'worklog.add', {
          ticket: 'AIENG-1',
          date: '2026-10-01',
          minutes: 405,
          request_id: 'ai-worklog-001',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post(b, 'worklog.add', {
          ticket: 'AIENG-1',
          date: '2026-10-01',
          minutes: 100,
          request_id: 'bad-cross-001',
        })
      ).status,
    ).not.toBe(200);
    expect(
      (
        await post(
          b,
          'worklog.add',
          { ticket: 'MAYA-1', date: '2026-10-01', minutes: 180, request_id: 'maya-worklog-001' },
          fresh,
        )
      ).status,
    ).toBe(200);
    const aLogs = (await (await post(a, 'time.report', {}, fresh)).json()).value.logs;
    const bLogs = (await (await post(b, 'time.report', {}, fresh)).json()).value.logs;
    expect(aLogs.map((l: { minutes: number }) => l.minutes)).toEqual([405]);
    expect(bLogs.map((l: { minutes: number }) => l.minutes)).toEqual([180]);
    expect(
      (await post(a, 'timer.start', { ticket: 'AIENG-1', request_id: 'ai-timer-001' })).status,
    ).toBe(200);
    expect(
      (await workspace('archive', { slug: a, revision: 1, request_id: 'archive-ai-001' })).status,
    ).not.toBe(200);
    const timer = (await (await post(a, 'timer.status', {})).json()).value.timer;
    expect(timer.ticket).toBe('AIENG-1');
    expect(
      (
        await post(a, 'timer.discard', {
          id: timer.id,
          request_id: 'discard-ai-001',
          confirm: true,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await workspace('rename', {
          slug: a,
          revision: 1,
          name: 'AI Engineer Renamed',
          request_id: 'rename-ai-001',
        })
      ).status,
    ).toBe(200);
    expect(
      (await workspace('archive', { slug: a, revision: 1, request_id: 'archive-stale-001' }))
        .status,
    ).not.toBe(200);
    expect(
      (await workspace('archive', { slug: a, revision: 2, request_id: 'archive-ai-002' })).status,
    ).toBe(200);
    expect((await post(a, 'time.report', {}, fresh)).status).toBe(200);
    expect((await post(a, 'ticket.create', { title: 'Forbidden archived edit' })).status).toBe(403);
    expect(
      (await workspace('restore', { slug: a, revision: 3, request_id: 'restore-ai-001' })).status,
    ).toBe(200);
    expect((await post(a, 'ticket.create', { title: 'Restored edit' })).status).toBe(200);
    expect(
      (await workspace('create', { name: 'Third', key: 'THIRD', request_id: 'create-third-001' }))
        .status,
    ).toBe(200);
    expect((await list(make())).projects).toHaveLength(4);
    expect(github.files(repo)['README.md']).toBe('Fictional test data');
    const files = github.files(repo);
    expect(files['projects/' + a + '/.clara/config.json']).toContain('AI Engineer Renamed');
    expect(files['projects/' + b + '/.clara/config.json']).toContain('Maya AI');
    expect(
      (await h(req('/api/projects/' + a + '/mcp', { method: 'POST', body: '{}' }))).status,
    ).toBe(401);
    for (const [slug, other, key] of [
      [a, 'MAYA-1', 'AIENG'],
      [b, 'AIENG-1', 'MAYA'],
    ] as const) {
      const transport = new StreamableHTTPClientTransport(
        new URL(origin + '/api/projects/' + slug + '/mcp'),
        {
          fetch: async (url, init) => h(new Request(url, init)),
          requestInit: { headers: { authorization: 'Bearer ' + owner } },
        },
      );
      const client = new Client(
        { name: 'codex-cli', version: '1.0.0' },
        { versionNegotiation: { mode: 'auto' } },
      );
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toContain('clara_create');
      expect(tools.tools.map((t) => t.name)).not.toContain('worklog.add');
      const made = await client.callTool({
        name: 'clara_create',
        arguments: { title: 'MCP sample ' + key },
      });
      expect(made.isError).not.toBe(true);
      const read = await client.callTool({ name: 'clara_project', arguments: { time: true } });
      expect(JSON.stringify(read)).toContain(key + '-1');
      expect(JSON.stringify(read)).not.toContain(other);
      await client.close();
    }
    const before = github.files(repo);
    github.limit(1797860000);
    expect((await h(req('/api/workspace', { headers }))).status).toBe(429);
    github.restore();
    expect(github.files(repo)).toEqual(before);
    github.push(repo, { 'workspace.json': 'invalid' });
    expect((await h(req('/api/workspace', { headers }))).status).toBeGreaterThanOrEqual(400);
    expect((await workspace('initialize', {})).status).toBeGreaterThanOrEqual(400);
    expect(github.files(repo)['workspace.json']).toBe('invalid');
  });
  it('refuses a public repo, preview pointed at production, and invalid config', async () => {
    const publicRepo = 'owner/Clara_Public';
    github.repo(publicRepo, { 'README.md': 'public' }, { private: false });
    const publicUser = github.user({ login: 'owner', id: 1, read: [], write: [publicRepo] });
    const publicHandler = hostedHandler(
      { ...env, CLARA_REPO: publicRepo },
      { fetch: github.fetch },
    );
    expect((await signIn(publicHandler, publicUser, 'public-cookie')).status).toBe(403);
    for (const override of [
      { VERCEL_ENV: 'preview' },
      { CLARA_PUBLIC_READ: 'true' },
      { CLARA_URL: 'https://owner:secret@example.invalid' },
      { CLARA_ALLOWED_GITHUB_USERS: '' },
    ]) {
      const invalid = hostedHandler({ ...env, ...override }, { fetch: github.fetch });
      const response = await invalid(req('/api/workspace'));
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain('secret@example');
    }
  });
});
