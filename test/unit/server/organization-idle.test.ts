import { describe, expect, it } from 'vitest';
import { fixedEnv } from '../../../library/env.js';
import { hostedOptionsFromEnv, sealer } from '../../../server/hosted.js';
import { organizationHostedApp } from '../../../server/organization-hosted.js';
import { fakeOrganizationGitHub } from '../../helpers/fake-organization-github.js';

const ORIGIN = 'https://clara.example.invalid';
const HOUR = 60 * 60 * 1000;
const COOKIE = '__Host-clara-org';
const at = (ms: number) => new Date(ms).toISOString();
const readSessionCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((x) => x.startsWith(`${COOKIE}=`))
    ?.split(';')[0] ?? '';

function fixture(absoluteSeconds?: number) {
  const f = fakeOrganizationGitHub(ORIGIN);
  const started = Date.now() - 12 * HOUR;
  const env = fixedEnv({ start: at(started), stepMs: 0 });
  const app = organizationHostedApp({
    ...hostedOptionsFromEnv(f.env),
    env,
    fetch: f.fetcher,
    ...(absoluteSeconds === undefined ? {} : { sessionSeconds: absoluteSeconds }),
  });
  const req = (path: string, cookie = '', method = 'GET', extra: Record<string, string> = {}) =>
    app.request(ORIGIN + path, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        origin: ORIGIN,
        ...extra,
      },
    });
  const signIn = async () => {
    const initial = await req('/api/auth/login');
    const sid = new URL(initial.headers.get('location') ?? '').searchParams.get('state');
    const code = crypto.randomUUID();
    f.github.oauth.codes.set(code, f.humans.get('owner')?.token ?? '');
    const out = await req(
      `/api/auth/callback?code=${code}&state=${sid}`,
      initial.headers.get('set-cookie')?.split(';')[0],
    );
    expect(out.status).toBe(302);
    expect(readSessionCookie(out)).not.toBe('');
    return readSessionCookie(out);
  };
  return { req, env, started, signIn, f };
}

async function expectSignedOut(r: Response) {
  expect(r.status).toBe(401);
  expect(await r.json()).toMatchObject({ ok: false, error: { code: 'NOT_SIGNED_IN' } });
  expect(r.headers.has('set-cookie')).toBe(false);
}

describe('organization OAuth session inactivity', () => {
  it('expires at one hour even with repeated background reads and requires another OAuth callback', async () => {
    const f = fixture();
    const cookie = await f.signIn();
    const check = await f.req('/api/me', cookie);
    expect(await check.json()).toMatchObject({
      ok: true,
      value: {
        session: {
          idleExpiresAt: at(f.started + HOUR),
          absoluteExpiresAt: at(f.started + 8 * HOUR),
          serverNow: at(f.started),
        },
      },
    });
    f.env.advance(HOUR - 1);
    for (const p of ['/api/me', '/api/workspaces', '/api/workspace/timers']) {
      const before = await f.req(p, cookie);
      expect(before.status).toBe(200);
      expect(before.headers.has('set-cookie')).toBe(false);
    }
    f.env.advance(1);
    await expectSignedOut(await f.req('/api/me', cookie));
    await expectSignedOut(await f.req('/api/workspaces', cookie));
    await expectSignedOut(await f.req('/api/auth/activity', cookie, 'POST'));
    const newCookie = await f.signIn();
    expect(newCookie).not.toBe(cookie);
    expect((await f.req('/api/workspaces', newCookie)).status).toBe(200);
  });
  it('extends idle only from authenticated, same-origin activity; never extends absolute deadline', async () => {
    const f = fixture(90 * 60);
    const cookie = await f.signIn();
    f.env.advance(HOUR - 1);
    const cross = await f.req('/api/auth/activity', cookie, 'POST', {
      origin: 'https://other.example.invalid',
    });
    const sibling = await f.req('/api/auth/activity', cookie, 'POST', {
      'sec-fetch-site': 'same-site',
    });
    for (const response of [cross, sibling]) {
      expect(response.status).toBe(403);
      expect(response.headers.has('set-cookie')).toBe(false);
    }
    const refreshed = await f.req('/api/auth/activity', cookie, 'POST');
    expect(await refreshed.json()).toMatchObject({
      ok: true,
      value: {
        idleExpiresAt: at(f.started + 1.5 * HOUR),
        absoluteExpiresAt: at(f.started + 1.5 * HOUR),
      },
    });
    const renewed = readSessionCookie(refreshed);
    expect(renewed).not.toBe('');
    expect(renewed).not.toBe(cookie);
    f.env.advance(1);
    await expectSignedOut(await f.req('/api/me', cookie));
    expect((await f.req('/api/me', renewed)).status).toBe(200);
    f.env.advance(HOUR / 2);
    await expectSignedOut(await f.req('/api/auth/activity', renewed, 'POST'));
  });
  it('requires reauthentication for pre-upgrade cookies and never defeats logout revocation', async () => {
    const f = fixture();
    const legacy = await sealer(f.f.env.CLARA_SECRET, () => f.started).seal(
      COOKIE,
      { id: f.f.ownerId, version: 0 },
      8 * 60 * 60,
    );
    await expectSignedOut(await f.req('/api/me', `${COOKIE}=${legacy}`));
    const cookie = await f.signIn();
    const renewed = readSessionCookie(await f.req('/api/auth/activity', cookie, 'POST'));
    expect((await f.req('/api/auth/logout', renewed, 'POST')).status).toBe(303);
    await expectSignedOut(await f.req('/api/auth/activity', renewed, 'POST'));
    await expectSignedOut(await f.req('/api/me', cookie));
  });
});
