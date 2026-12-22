// Local browser proof: the real organization web build and hosted router, with
// synthetic GitHub accounts and a shared/manual clock. No live services or writes.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium, expect } from '@playwright/test';
import { fixedEnv } from '../library/env.js';
import { loadAssets } from '../server/assets.js';
import { hostedOptionsFromEnv } from '../server/hosted.js';
import { organizationHostedApp } from '../server/organization-hosted.js';
import { fakeOrganizationGitHub } from '../test/helpers/fake-organization-github.js';

const HOUR = 60 * 60 * 1000;
const t0 = new Date(Date.now() - 12 * HOUR);
const clock = fixedEnv({ start: t0.toISOString(), stepMs: 0 });
const screenshots = resolve(process.env.SCREEN_DIR ?? '../onboarding-idle-proof');
mkdirSync(screenshots, { recursive: true });
const cert = mkdtempSync(join(tmpdir(), 'clara-org-idle-tls-'));
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    join(cert, 'key.pem'),
    '-out',
    join(cert, 'cert.pem'),
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
  ],
  { stdio: 'ignore' },
);
let app: ReturnType<typeof organizationHostedApp>;
let fixture: ReturnType<typeof fakeOrganizationGitHub>;
let origin: string;
const server = serve({
  fetch: (r) => {
    const url = new URL(r.url);
    if (url.pathname === '/login/oauth/authorize') {
      const code = crypto.randomUUID();
      fixture.github.oauth.codes.set(code, fixture.humans.get('owner')?.token ?? '');
      const callback = new URL('/api/auth/callback', origin);
      callback.searchParams.set('code', code);
      callback.searchParams.set('state', url.searchParams.get('state') ?? '');
      return Response.redirect(callback, 302);
    }
    return app.fetch(r);
  },
  createServer,
  serverOptions: {
    key: readFileSync(join(cert, 'key.pem')),
    cert: readFileSync(join(cert, 'cert.pem')),
  },
  hostname: '127.0.0.1',
  port: 0,
});
if (!server.listening) await new Promise<void>((ok) => server.once('listening', () => ok()));
const address = server.address();
if (!address || typeof address === 'string') throw Error('Could not bind test server');
origin = `https://127.0.0.1:${address.port}`;
fixture = fakeOrganizationGitHub(origin);
app = organizationHostedApp({
  ...hostedOptionsFromEnv(fixture.env),
  assets: loadAssets(resolve('dist/web')),
  env: clock,
  fetch: fixture.fetcher,
  web: origin,
});
const browser = await chromium.launch({
  executablePath: process.env.CLARA_CHROMIUM || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'],
});
try {
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 393, height: 852 },
    isMobile: true,
  });
  await page.clock.install({ time: t0 });
  let renewals = 0;
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/auth/activity') renewals++;
  });
  await page.goto(origin);
  const signIn = page.getByRole('link', { name: 'Sign in with GitHub' });
  await signIn.click();
  await expect(signIn).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible();

  const advance = async (ms: number) => {
    clock.advance(ms);
    await page.clock.fastForward(ms);
  };
  await advance(30 * 60 * 1000);
  await page.evaluate(async () => {
    // Ordinary portal polling must not refresh a session.
    await fetch('/api/me');
    await fetch('/api/workspaces');
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  expect(renewals).toBe(0);

  const renewal = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/activity');
  await page.keyboard.press('Tab');
  expect((await renewal).status()).toBe(200);
  expect(renewals).toBe(1);

  await advance(HOUR - 30_000);
  await expect(signIn).toHaveCount(0);
  await advance(32_000);
  await expect(signIn).toBeVisible();
  await expect(page.getByText('Your session ended. Sign in again to continue.')).toBeVisible();
  expect(renewals).toBe(1);
  await page.screenshot({ path: join(screenshots, 'idle-expired-mobile.png') });

  await signIn.click();
  await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible();
  expect(pageErrors).toEqual([]);
  console.log(
    'PASS: human input renews, background and synthetic input do not, idle signs out, GitHub sign-in restores access',
  );
} finally {
  await browser.close();
  server.close();
  rmSync(cert, { recursive: true, force: true });
}
