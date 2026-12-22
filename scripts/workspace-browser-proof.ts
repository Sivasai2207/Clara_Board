// Actual built Clara served over localhost HTTPS; only GitHub's network is mocked.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium, expect, type Page } from '@playwright/test';
// @ts-expect-error Built handler.
import { hostedHandler } from '../dist/hosted.js';
import { fakeGitHub } from '../test/helpers/fake-github.js';

const out = resolve(process.env.SCREEN_DIR ?? '../v12-proof/hosted-ui');
mkdirSync(out, { recursive: true });
const cert = mkdtempSync(join(tmpdir(), 'clara-workspace-tls-'));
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
const github = fakeGitHub();
const repo = 'fictional/Clara_Data';
github.repo(repo, { 'README.md': 'Synthetic development data' });
const token = github.user({ login: 'learner', id: 1, read: [], write: [repo] });
let handler: (r: Request) => Promise<Response>;
let origin: string;
const server = serve({
  fetch: (r) => {
    const u = new URL(r.url);
    if (u.pathname === '/login/oauth/authorize') {
      const code = 'fake-browser-' + crypto.randomUUID();
      github.oauth.codes.set(code, token);
      return new Response(null, {
        status: 302,
        headers: {
          location:
            origin + '/api/auth/callback?code=' + code + '&state=' + u.searchParams.get('state'),
        },
      });
    }
    return handler(r);
  },
  createServer,
  serverOptions: {
    key: readFileSync(join(cert, 'key.pem')),
    cert: readFileSync(join(cert, 'cert.pem')),
  },
  hostname: '127.0.0.1',
  port: 0,
});
await new Promise<void>((ok) => server.once('listening', () => ok()));
const address = server.address();
if (!address || typeof address === 'string') throw Error('Bad address');
origin = 'https://127.0.0.1:' + address.port;
const make = () =>
  hostedHandler(
    {
      CLARA_REPO: repo,
      CLARA_MODE: 'workspace',
      CLARA_ALLOWED_GITHUB_USERS: 'learner',
      CLARA_URL: origin,
      GITHUB_CLIENT_ID: github.oauth.clientId,
      GITHUB_CLIENT_SECRET: github.oauth.clientSecret,
      CLARA_SECRET: 'fictional-local-only-'.repeat(3),
    },
    {
      fetch: async (url: RequestInfo | URL, init?: RequestInit) =>
        github.fetch(
          String(url).replace(
            origin + '/login/oauth/access_token',
            'https://github.com/login/oauth/access_token',
          ),
          init,
        ),
      githubWeb: origin,
      web: resolve('dist/web'),
    },
  );
handler = make();
const browser = await chromium.launch({
  executablePath: process.env.CLARA_CHROMIUM || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'],
});
const context = await browser.newContext({
  ignoreHTTPSErrors: true,
  viewport: { width: 1440, height: 1120 },
  colorScheme: 'dark',
  acceptDownloads: true,
});
const errors: string[] = [];
const p = await context.newPage();
p.on('pageerror', (e) => errors.push(e.message));
p.on('requestfailed', (req) =>
  console.log('failed navigation', req.url().split('?')[0], req.failure()),
);
p.on('response', (r) => {
  if (r.request().isNavigationRequest())
    console.log('navigation', r.status(), r.url().split('?')[0]);
});
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled', fullPage: true });
};
const report: Record<string, unknown> = { checks: [], githubRequests: {} };
const mark = (step: string) => {
  (report.checks as string[]).push(step);
  console.log('PASS ' + step);
};
const requestCount = () => github.counted();
const counted = (name: string, start: number) => {
  (report.githubRequests as Record<string, number>)[name] = requestCount() - start;
};
const api = async (slug: string, operation: string, input: object) => {
  const answer = await context.request.post(origin + '/api/ops/' + operation, {
    headers: { origin, 'x-clara-project': slug },
    data: input,
  });
  if (!answer.ok())
    throw Error(operation + ' ' + answer.status() + ': ' + (await answer.text()).slice(0, 400));
  return (await answer.json()).value;
};
async function goProject(slug: string, view = 'board', page = p) {
  const target = origin + '/?project=' + slug + '#/' + view;
  if (page.url() === target) await page.reload();
  else await page.goto(target);
  await expect(page.locator('.header-title')).toBeVisible({ timeout: 20000 });
}
async function time(page: Page, month: string) {
  await page.evaluate(() => (location.hash = '#/time'));
  await expect(page.getByRole('heading', { name: 'Monthly calendar' })).toBeVisible({
    timeout: 20000,
  });
  await page.getByLabel('Choose month').fill(month);
  await page.getByLabel('Choose month').blur();
}
async function project(name: string, key: string, prefix: string) {
  await p.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(p.getByRole('dialog', { name: 'Create project' })).toBeVisible();
  await shot(p, prefix + '_empty_form');
  await p.getByLabel('Project name').fill(name);
  await p.getByLabel('Project key').fill(key);
  await shot(p, prefix + '_filled_before_submit');
  await p.getByRole('dialog').getByRole('button', { name: 'Create project' }).click();
  await expect(p.locator('.header-title')).toBeVisible({ timeout: 20000 });
  await expect(p.locator('.project-name').first()).toHaveText(name);
  await shot(p, prefix + '_created_empty_board');
}
async function chooseDuration(page: Page, name: string, duration: string) {
  const parts = /^(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec(duration);
  if (!parts) throw Error('Invalid proof duration: ' + duration);
  const group = page.getByRole('group', { name, exact: true });
  await group.getByLabel('Hours', { exact: true }).selectOption(parts[1] ?? '0');
  await group.getByLabel('Minutes', { exact: true }).selectOption(parts[2] ?? '0');
}
async function createTicket(page: Page, title: string, estimate: string, prefix: string) {
  await page.getByRole('button', { name: 'Add ticket', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'New ticket' })).toBeVisible();
  await shot(page, prefix + '_empty_ticket');
  await page.getByLabel('Title', { exact: true }).fill(title);
  await chooseDuration(page, 'Time estimate', estimate);
  await shot(page, prefix + '_ticket_filled');
  await page
    .getByRole('dialog', { name: 'New ticket' })
    .getByRole('button', { name: 'Add ticket' })
    .click();
  await expect(page.getByRole('heading', { name: 'Work log', exact: true })).toBeVisible();
  await shot(page, prefix + '_ticket_saved');
}
async function addTop(
  page: Page,
  ticket: string,
  day: string,
  duration: string,
  note: string,
  prefix: string,
) {
  await page.getByRole('button', { name: new RegExp('^' + day + ' ') }).click();
  await page.getByRole('button', { name: 'Add time', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Log time' })).toBeVisible();
  await expect(page.getByLabel('Study date')).toHaveValue(day);
  await shot(page, prefix + '_empty_log');
  await page.getByLabel('Ticket', { exact: true }).selectOption(ticket);
  await chooseDuration(page, 'Duration', duration);
  await page.getByLabel('Note', { exact: true }).fill(note);
  await shot(page, prefix + '_log_filled_before_submit');
  await page.getByRole('button', { name: 'Save time', exact: true }).click();
  await expect(page.getByText(note, { exact: true })).toBeVisible();
  await shot(page, prefix + '_log_confirmed');
}
try {
  await p.goto(origin);
  await expect(p.getByRole('link', { name: 'Sign in with GitHub' })).toBeVisible();
  await shot(p, '01_sign_in');
  await p.getByRole('link', { name: 'Sign in with GitHub' }).click();
  await expect(p.getByRole('button', { name: 'Set up workspace' })).toBeVisible();
  await shot(p, '02_initialize_prompt');
  await p.getByRole('button', { name: 'Set up workspace' }).click();
  await expect(p.getByText('No projects yet', { exact: true })).toBeVisible();
  await shot(p, '03_empty_workspace');
  mark('Authenticated setup from empty private repo via UI');
  let start = requestCount();
  await project('AI Engineer Preparation', 'AIENG', '04_AI');
  counted('create AI and open', start);
  const a = 'ai-engineer-preparation';
  const b = 'maya-ai';
  await createTicket(p, 'Python setup and virtual environments', '6h', '05_AI');
  await time(p, '2026-10');
  await expect(p.locator('.time-kpis')).toContainText('0m');
  await shot(p, '06_AI_empty_calendar');
  start = requestCount();
  await addTop(p, 'AIENG-1', '2026-10-01', '6h 45m', 'Synthetic practice session', '07_AI');
  counted('add AI worklog and refresh', start);
  let seed = 1427;
  const rng = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const titles = [
    'Python setup and virtual environments',
    'Variables and expressions',
    'Strings and formatting',
    'Lists and tuples',
    'Dictionaries and sets',
    'Control flow',
    'Functions and scope',
    'File I/O and pathlib',
    'Exceptions and validation',
    'Modules and packages',
    'Git branching',
    'Python CLI journal',
    'Unit test basics',
    'Pytest fixtures',
    'HTTP request practice',
    'FastAPI health endpoint',
    'Pydantic request models',
    'SQL select and joins',
    'PostgreSQL schema practice',
    'API integration tests',
    'Refactor project memory',
    'Review and document learning',
  ];
  const dates = Array.from({ length: 31 }, (_, i) => new Date(Date.UTC(2026, 9, i + 1)))
    .filter((d) => d.getUTCDay() !== 0 && d.getUTCDay() !== 6)
    .map((d) => d.toISOString().slice(0, 10));
  const fixture = dates.map((date, i) => ({
    date,
    title: titles[i] ?? 'Study session ' + i,
    minutes: 120 + Math.floor(rng() * 25) * 15,
  }));
  for (const [i, row] of fixture.entries()) {
    if (i > 0) {
      const t = await api(a, 'ticket.create', { title: row.title, estimate_minutes: 360 });
      await api(a, 'worklog.add', {
        ticket: t.ticket.id,
        date: row.date,
        minutes: row.minutes,
        note: 'Synthetic practice session: ' + row.title,
        request_id: 'oct-fixture-' + i,
      });
    }
    await api(a, 'ticket.move', {
      id: 'AIENG-' + (i + 1),
      to: i % 3 !== 2 ? 'done' : 'in_progress',
    });
  }
  await goProject(a, 'time');
  await time(p, '2026-10');
  await expect(p.locator('.time-kpis')).toContainText('116h 15m', { timeout: 20000 });
  await expect(p.locator('.time-day-task')).toHaveCount(22);
  const weeks = await p.locator('.time-week-total').allTextContents();
  expect(weeks).toEqual(['13h', '27h 15m', '29h 45m', '24h 30m', '21h 45m']);
  await shot(p, '08_AI_22_tasks_116h15m');
  await p.setViewportSize({ width: 2048, height: 1400 });
  await shot(p, '08b_AI_2048_month');
  await p.setViewportSize({ width: 1440, height: 1120 });
  mark('AI 22 tasks 22 sessions 6975m and all five week totals');
  await p
    .getByRole('link', { name: /all projects/i })
    .first()
    .click();
  await expect(p.getByRole('button', { name: 'Create project', exact: true })).toBeVisible();
  await project('Maya AI', 'MAYA', '09_Maya');
  await createTicket(p, 'Maya API design', '2h', '10_Maya');
  await time(p, '2026-12');
  await expect(p.locator('.time-kpis')).toContainText('0m');
  await shot(p, '11_Maya_empty_calendar');
  await addTop(p, 'MAYA-1', '2026-12-06', '35m', 'Maya first session', '12_Maya');
  const m2 = await api(b, 'ticket.create', { title: 'Maya memory design', estimate_minutes: 180 });
  const m3 = await api(b, 'ticket.create', { title: 'Maya voice design', estimate_minutes: 60 });
  await api(b, 'ticket.move', { id: 'MAYA-1', to: 'done' });
  await api(b, 'ticket.move', { id: m2.ticket.id, to: 'done' });
  await api(b, 'ticket.move', { id: m3.ticket.id, to: 'in_progress' });
  for (const [i, [ticket, date, minutes]] of [
    ['MAYA-1', '2026-12-08', 50],
    [m2.ticket.id, '2026-12-09', 45],
    [m2.ticket.id, '2026-12-11', 30],
    [m3.ticket.id, '2026-12-13', 20],
    [m2.ticket.id, '2026-11-28', 55],
  ].entries())
    await api(b, 'worklog.add', { ticket, date, minutes, request_id: 'maya-fixture-' + i });
  await goProject(b, 'time');
  await time(p, '2026-12');
  await expect(p.locator('.time-kpis')).toContainText('3h');
  await expect(p.locator('.time-day-task')).toHaveCount(5);
  await expect(p.locator('.time-kpis')).toContainText('2h 5m');
  await expect(p.locator('.time-kpis')).toContainText('2 / 3');
  expect((await p.locator('.time-week-total').allTextContents()).slice(0, 2)).toEqual([
    '35m',
    '2h 25m',
  ]);
  await shot(p, '13_Maya_December_3h');
  await addTop(p, 'MAYA-2', '2026-12-08', '25m', 'Temporary acceptance log', '13a_Maya_edit');
  await expect(p.locator('.time-kpis')).toContainText('3h 25m');
  const row = p.getByRole('row').filter({ hasText: 'Temporary acceptance log' });
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  await chooseDuration(p, 'Duration', '30m');
  await shot(p, '13a_Maya_edit_30m_before');
  await p.getByRole('button', { name: 'Save time', exact: true }).click();
  await expect(p.locator('.time-kpis')).toContainText('3h 30m');
  await shot(p, '13a_Maya_edit_saved');
  p.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(p.locator('.time-kpis')).toContainText('3h');
  await shot(p, '13a_Maya_delete_restored');
  mark('Maya add 25m, edit 30m, delete restores 180m and 125m remaining');
  const mayaState = await api(b, 'time.report', {});
  expect(mayaState.logs.reduce((s: number, l: { minutes: number }) => s + l.minutes, 0)).toBe(235);
  expect(JSON.stringify(mayaState)).not.toContain('AIENG-');
  const aiState = await api(a, 'time.report', {});
  expect(aiState.logs.reduce((s: number, l: { minutes: number }) => s + l.minutes, 0)).toBe(6975);
  expect(JSON.stringify(aiState)).not.toContain('MAYA-');
  mark('Maya month 180m, lifetime 235m; AI remains 6975m with no mix');
  await goProject(a, 'time');
  await p.evaluate(() => (location.hash = '#/ticket/AIENG-1'));
  await expect(p.getByRole('button', { name: 'Start timer' })).toBeVisible();
  await p.getByRole('button', { name: 'Start timer' }).click();
  await expect(p.getByRole('button', { name: 'Stop timer' }).first()).toBeVisible();
  await shot(p, '13b_AI_running_timer');
  await goProject(b, 'time');
  await expect(p.getByText(/Running timer in AI Engineer Preparation/)).toBeVisible({
    timeout: 20000,
  });
  await shot(p, '13c_Maya_other_project_timer');
  await p.getByRole('link', { name: 'Open project', exact: true }).click();
  await expect(p.getByRole('button', { name: 'Stop timer' }).first()).toBeVisible();
  await p.getByRole('button', { name: 'Stop timer' }).first().click();
  await expect(p.getByRole('dialog', { name: /Review stopped timer/i })).toBeVisible();
  const review = p.getByRole('dialog', { name: /Review stopped timer/i });
  await chooseDuration(p, 'Duration', '24h 1m');
  await expect(review.getByLabel('Confirm long session')).toBeVisible();
  await expect(review.getByRole('button', { name: 'Save time', exact: true })).toBeDisabled();
  await review.getByLabel('Confirm long session').check();
  await expect(review.getByRole('button', { name: 'Save time', exact: true })).toBeEnabled();
  await shot(p, '13d_AI_timer_review');
  p.once('dialog', (d) => d.accept());
  await p.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(p.getByRole('dialog', { name: /Review stopped timer/i })).toHaveCount(0);
  mark('Active project timer shown in other project; review and discard in original project');
  await p.goto(origin + '/#/projects');
  await expect(p.getByRole('link', { name: 'Open AI Engineer Preparation' })).toBeVisible();
  await expect(p.getByRole('link', { name: 'Open Maya AI' })).toBeVisible();
  await shot(p, '14_switcher_two_projects');
  await project('Third Project', 'THIRD', '15_Third');
  await p.goto(origin + '/#/projects');
  const card = p.locator('.projects-card').filter({ hasText: 'Third Project' });
  await card.getByRole('button', { name: 'Rename' }).click();
  await p.getByLabel('Project name').fill('Third Renamed');
  await shot(p, '16_rename_before');
  await p.getByRole('button', { name: 'Save name' }).click();
  await expect(p.getByRole('link', { name: 'Open Third Renamed' })).toBeVisible();
  await p
    .locator('.projects-card')
    .filter({ hasText: 'Third Renamed' })
    .getByRole('button', { name: 'Archive' })
    .click();
  await shot(p, '17_archive_before');
  await p.getByRole('button', { name: 'Archive project' }).click();
  await expect(p.getByText('Archived · read-only')).toBeVisible();
  await shot(p, '18_archived_list');
  await p.getByRole('link', { name: 'Open Third Renamed' }).click();
  await expect(p.getByText(/Archived project · read-only/)).toBeVisible();
  await expect(p.getByRole('button', { name: 'Add ticket' })).toHaveCount(0);
  await shot(p, '19_archived_board_readonly');
  await p.goto(origin + '/#/projects');
  await p.getByRole('button', { name: 'Restore' }).click();
  await p.getByRole('button', { name: 'Restore project' }).click();
  await expect(p.getByText('Archived · read-only')).toHaveCount(0);
  await shot(p, '20_restored_projects');
  mark('Third project created, renamed, archived, restored via UI');
  handler = make();
  await goProject(a, 'time');
  await time(p, '2026-10');
  await expect(p.locator('.time-kpis')).toContainText('116h 15m', { timeout: 20000 });
  await shot(p, '21_fresh_handler_deep_link');
  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await goProject(b, 'time', mobile);
  await time(mobile, '2026-12');
  await expect(mobile.locator('.time-kpis')).toContainText('3h');
  expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
  await shot(mobile, '22_mobile_Maya_month');
  await mobile.getByRole('button', { name: 'Add time', exact: true }).click();
  await shot(mobile, '23_mobile_top_add_time');
  await mobile.getByRole('button', { name: 'Cancel' }).click();
  await mobile.goto(origin + '/#/projects');
  await shot(mobile, '24_mobile_project_switcher');
  await mobile.emulateMedia({ colorScheme: 'light' });
  await shot(mobile, '25_mobile_project_switcher_light');
  await goProject(b, 'time', mobile);
  await time(mobile, '2026-12');
  await expect(mobile.locator('.time-kpis')).toContainText('3h');
  await shot(mobile, '26_mobile_light_month');
  mark('Fresh hosted handler persisted project data; mobile 390 no overall overflow');
  expect(errors).toEqual([]);
  report.errors = errors;
  report.aiMinutes = 6975;
  report.mayaMinutes = 235;
  report.weeks = weeks;
  report.fictional = true;
  writeFileSync(join(out, 'browser-results.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (e) {
  console.error(e);
  console.log(
    'current',
    p.url().split('?')[0],
    (
      await p
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(0, 500),
    errors,
  );
  await shot(p, 'FAILED_current_state').catch(() => undefined);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.closeAllConnections?.();
  server.close();
}
