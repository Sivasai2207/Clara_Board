import { describe, expect, it } from 'vitest';
// @ts-expect-error The published Vercel bundle is generated at build time.
import { hostedHandler } from '../../dist/hosted.js';
import { serializeConfig } from '../../library/format/config.js';
import { makeConfig } from '../helpers/factory.js';
import { fakeGitHub } from '../helpers/fake-github.js';

describe('Native Clara time logs on a fresh hosted handler', () => {
  it('writes two study sessions to the mock private GitHub repo and reads them back', async () => {
    const origin = 'https://study.example.invalid';
    const repo = 'test/study';
    const github = fakeGitHub();
    github.repo(repo, { '.clara/config.json': serializeConfig(makeConfig()) }, { private: true });
    const user = github.user({ login: 'learner', id: 7, read: [], write: [repo] });
    const env = {
      CLARA_REPO: repo,
      GITHUB_CLIENT_ID: github.oauth.clientId,
      GITHUB_CLIENT_SECRET: github.oauth.clientSecret,
      CLARA_SECRET: 'test-only-'.repeat(6),
    };
    const make = () => hostedHandler(env, { fetch: github.fetch });
    const handler = make();
    const req = (path: string, init?: RequestInit) => new Request(origin + path, init);
    expect((await handler(req('/api/session'))).status).toBe(401);
    const start = await handler(req('/api/auth/login'));
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state');
    github.oauth.codes.set('fictional-code', user);
    const complete = await handler(
      req(`/api/auth/callback?code=fictional-code&state=${state}`, {
        headers: { cookie: (start.headers.get('set-cookie') ?? '').split(';')[0] ?? '' },
      }),
    );
    const cookie =
      (
        complete.headers.getSetCookie().find((line: string) => line.startsWith('__Host-clara=')) ??
        ''
      ).split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    const headers = { cookie, origin, 'content-type': 'application/json' };
    const post = (name: string, body: object) =>
      req(`/api/ops/${name}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const create = await handler(post('ticket.create', { title: 'Practice Python file I/O' }));
    expect(create.status).toBe(200);
    const a = 'Read file I/O docs',
      b = 'Practice working with files';
    for (const [index, note] of [a, b].entries())
      expect(
        (
          await handler(
            post('worklog.add', {
              ticket: 'GEN-1',
              date: '2026-12-07',
              minutes: 35,
              note,
              request_id: `hosted-request-${index}`,
            }),
          )
        ).status,
      ).toBe(200);
    const fresh = make();
    const persisted = await fresh(post('time.report', {}));
    expect(persisted.status).toBe(200);
    const body = await persisted.text();
    expect(body).toContain(a);
    expect(body).toContain(b);
    // Separate hosted handlers race on the same Git ref. The native adapter retries or refuses.
    const racing = await Promise.all([
      handler(post('timer.start', { ticket: 'GEN-1', request_id: 'hosted-timer-start' })),
      fresh(post('timer.start', { ticket: 'GEN-1', request_id: 'hosted-timer-duplicate' })),
    ]);
    expect(racing.filter((r: Response) => r.status === 200)).toHaveLength(1);
    expect(
      (
        await handler(
          req('/api/ops/time.report', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: '{}',
          }),
        )
      ).status,
    ).toBe(401);
    const reader = github.user({ login: 'reader', id: 8, read: [repo], write: [] });
    const login = await handler(req('/api/auth/login'));
    const readerState = new URL(login.headers.get('location') ?? '').searchParams.get('state');
    github.oauth.codes.set('reader-code', reader);
    const readerBack = await handler(
      req(`/api/auth/callback?code=reader-code&state=${readerState}`, {
        headers: { cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '' },
      }),
    );
    const readerCookie =
      (
        readerBack.headers
          .getSetCookie()
          .find((line: string) => line.startsWith('__Host-clara=')) ?? ''
      ).split(';')[0] ?? '';
    expect(readerCookie).not.toBe('');
    const asReader = (name: string, body: object) =>
      handler(
        req(`/api/ops/${name}`, {
          method: 'POST',
          headers: { cookie: readerCookie, origin, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    expect((await asReader('time.report', {})).status).toBe(200);
    expect(
      (
        await asReader('worklog.add', {
          ticket: 'GEN-1',
          date: '2026-12-07',
          minutes: 35,
          request_id: 'reader-denied',
        })
      ).status,
    ).toBe(403);
    const files = github.files(repo);
    expect(
      Object.entries(files)
        .filter(([p]) => p.startsWith('.clara/activity/'))
        .map(([, value]) => value)
        .join('\n'),
    ).toContain(b);
  });
});
