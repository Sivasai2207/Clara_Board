// v1.3 actual built hosted handler, isolated fake GitHub OAuth + App installation,
// real Chromium, synthetic identities and local HTTPS only. No real service calls.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { type BrowserContext, chromium, expect, type Page } from '@playwright/test';
// @ts-expect-error Built handler.
import { hostedHandler } from '../dist/hosted.js';
import { fakeOrganizationGitHub } from '../test/helpers/fake-organization-github.js';

// Test-only deterministic fixture and independent expected totals (no application aggregators).
const seed = 0x434c4152;
let randomState = seed;
const fixtureDays = Array.from({ length: 31 }, (_, i) => new Date(Date.UTC(2026, 9, i + 1)));
const expectedEntries = fixtureDays
  .filter((d) => ![0, 6].includes(d.getUTCDay()))
  .map((day, i) => {
    randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
    const monday = new Date(day);
    monday.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    return {
      date: day.toISOString().slice(0, 10),
      monday: monday.toISOString().slice(0, 10),
      ticketId: 'AIENG-' + (i + 1),
      minutes: 120 + 15 * (randomState % 25),
    };
  });
const sumMinutes = (rows: { minutes: number }[]) => rows.reduce((n, row) => n + row.minutes, 0);
const totalMinutes = sumMinutes(expectedEntries);
const teamA = sumMinutes(expectedEntries.slice(0, 12));
const teamB = sumMinutes(expectedEntries.slice(12));
const expectedDays = fixtureDays.map((day) => {
  const date = day.toISOString().slice(0, 10);
  return { date, minutes: expectedEntries.find((row) => row.date === date)?.minutes ?? 0 };
});
const expectedWeeks = [...new Set(expectedEntries.map((row) => row.monday))].map((date) => ({
  date,
  minutes: sumMinutes(expectedEntries.filter((row) => row.monday === date)),
}));
const fmt = (minutes: number) =>
  [
    Math.floor(minutes / 60) ? Math.floor(minutes / 60) + 'h' : '',
    minutes % 60 ? (minutes % 60) + 'm' : '',
  ]
    .filter(Boolean)
    .join(' ') || '0m';

const out = resolve(process.env.SCREEN_DIR ?? '../v13-proof/organization-ui');
mkdirSync(out, { recursive: true });
const cert = mkdtempSync(join(tmpdir(), 'clara-org-tls-'));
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
let handler: (r: Request) => Promise<Response>,
  origin: string,
  login = 'owner';
let fixture: ReturnType<typeof fakeOrganizationGitHub>;
const server = serve({
  fetch: (r) => {
    const u = new URL(r.url);
    if (u.pathname === '/login/oauth/authorize') {
      const code = 'browser-' + crypto.randomUUID();
      const human = fixture.humans.get(login);
      if (!human) return new Response(null, { status: 404 });
      fixture.github.oauth.codes.set(code, human.token);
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
if (!address || typeof address === 'string') throw Error('Bad local address');
origin = 'https://127.0.0.1:' + address.port;
fixture = fakeOrganizationGitHub(origin);
const make = () =>
  hostedHandler(fixture.env, {
    fetch: fixture.fetcher,
    githubWeb: origin,
    web: resolve('dist/web'),
  });
handler = make();
const browser = await chromium.launch({
  executablePath: process.env.CLARA_CHROMIUM || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'],
});
const errors: string[] = [];
const marks: string[] = [];
const context = await browser.newContext({
  ignoreHTTPSErrors: true,
  viewport: { width: 1440, height: 1000 },
  colorScheme: 'light',
  acceptDownloads: true,
});
const current = await context.newPage();
function attach(p: Page) {
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('response', (r) => {
    if (r.status() >= 400 && r.request().method() !== 'GET')
      console.log('HTTP', r.status(), r.url().split('?')[0]);
  });
}
attach(current);
const shot = async (p: Page, name: string, mask = false) => {
  await p.waitForTimeout(150);
  await p.screenshot({
    path: join(out, name + '.png'),
    animations: 'disabled',
    fullPage: true,
    ...(mask ? { mask: [p.getByRole('textbox', { name: 'Secret token' })] } : {}),
  });
};
const mark = (s: string) => {
  marks.push(s);
  console.log('PASS ' + s);
};
const auth = async (p: Page, who: string) => {
  login = who;
  await p.goto(origin);
  await expect(p.getByRole('link', { name: 'Sign in with GitHub' })).toBeVisible({
    timeout: 20000,
  });
  await p.getByRole('link', { name: 'Sign in with GitHub' }).click();
  await expect(
    p.getByRole('heading', {
      name: 'Workspaces',
      exact: true,
    }),
  ).toBeVisible({
    timeout: 20000,
  });
};
const raw = async (
  ctx: BrowserContext,
  url: string,
  method = 'GET',
  data?: object,
  slug?: string,
) => {
  const r = await ctx.request.fetch(origin + url, {
    method,
    headers: { origin, ...(slug ? { 'x-clara-project': slug } : {}) },
    ...(data ? { data } : {}),
  });
  if (!r.ok())
    throw Error(method + ' ' + url + ' ' + r.status() + ': ' + (await r.text()).slice(0, 400));
  return (await r.json()).value;
};
const open = async (p: Page, path: string, title: string) => {
  await p.goto(origin + path);
  await expect(p.getByRole('heading', { name: title, exact: true }).first()).toBeVisible({
    timeout: 20000,
  });
};
const workspace = async (name: string, desc: string, n: string) => {
  await current.getByRole('button', { name: 'Create workspace', exact: true }).first().click();
  await expect(current.getByRole('dialog', { name: 'Create workspace' })).toBeVisible();
  await shot(current, n + '_workspace_empty');
  await current.getByLabel('Workspace name').fill(name);
  await current.getByLabel('Description (optional)').fill(desc);
  await shot(current, n + '_workspace_filled');
  await current.getByRole('dialog').getByRole('button', { name: 'Create workspace' }).click();
  await expect(current.getByRole('dialog', { name: 'Create workspace' })).toHaveCount(0);
  await expect(current.getByRole('link', { name, exact: true })).toBeVisible();
  await shot(current, n + '_workspace_saved');
  const list = await raw(context, '/api/workspaces?limit=100');
  return list.find((w: { name: string }) => w.name === name);
};
const project = async (w: { id: string; name: string }, name: string, key: string, n: string) => {
  await open(current, '/#/workspaces/' + w.id, w.name);
  await current.getByRole('button', { name: 'Create project', exact: true }).first().click();
  await shot(current, n + '_project_empty');
  await current.getByLabel('Project name').fill(name);
  await current.getByLabel('Project key').fill(key);
  await shot(current, n + '_project_filled');
  await current.getByRole('dialog').getByRole('button', { name: 'Create project' }).click();
  await expect(current.getByRole('dialog', { name: 'Create project' })).toHaveCount(0);
  await expect(current.getByRole('link', { name, exact: true })).toBeVisible();
  await shot(current, n + '_project_saved');
  const list = await raw(context, '/api/workspaces/' + w.id + '/projects');
  return list.find((p: { name: string }) => p.name === name);
};
const url = (w: { id: string }, p: { id: string }, view = 'home') =>
  '/#/workspaces/' + w.id + '/projects/' + p.id + '/' + view;
const api = (w: { id: string }, p: { id: string }) =>
  '/api/workspaces/' + w.id + '/projects/' + p.id;
const grant = async (w: { id: string }, p: { id: string }, who: string, n: string) => {
  await open(current, url(w, p, 'members'), 'Project people');
  await shot(current, n + '_project_people_before');
  await current.getByRole('button', { name: 'Add people' }).click();
  await shot(current, n + '_add_people_empty');
  await current.getByLabel('GitHub login').fill(who);
  await current.getByRole('button', { name: 'Find account' }).click();
  await expect(current.getByRole('button', { name: 'Grant access' })).toBeEnabled();
  await shot(current, n + '_grant_before_submission');
  await current.getByRole('button', { name: 'Grant access' }).click();
  await expect(current.getByRole('dialog', { name: 'Add people' })).toHaveCount(0);
  await expect(current.getByText('@' + who, { exact: true })).toBeVisible();
  await shot(current, n + '_grant_confirmed');
};
try {
  await current.goto(origin);
  await expect(current.getByRole('link', { name: 'Sign in with GitHub' })).toBeVisible({
    timeout: 20000,
  });
  await shot(current, '01_signin');
  await auth(current, 'owner');
  await shot(current, '02_owner_empty_workspace');
  const learning = await workspace('Learning', 'AI engineering and Python practice', '03');
  const ai = await project(learning, 'AI Engineer', 'AIENG', '04');
  await open(current, '/#/workspaces', 'Workspaces');
  const personal = await workspace('Personal', 'Private projects and home lab', '05');
  const maya = await project(personal, 'Maya AI', 'MAYA', '06');
  await open(current, '/#/workspaces', 'Workspaces');
  await shot(current, '07_owner_workspace_chooser');
  mark('Owner created two independent workspaces and projects using UI');
  await open(current, '/#/organization/people', 'People');
  await shot(current, '08_people_directory');

  // Seed enough synthetic members in the local GitHub fixture to exercise real server pagination.
  const manifestPath = 'organization/manifest.json';
  const manifestBeforePaging = fixture.github.files(fixture.repo)[manifestPath];
  if (!manifestBeforePaging) throw Error('Missing test organization manifest');
  const directory = JSON.parse(manifestBeforePaging) as typeof fixture.manifest;
  directory.users.push(
    ...Array.from({ length: 51 }, (_, n) => ({
      id: crypto.randomUUID(),
      githubId: String(10_000 + n),
      login: 'pager-' + n,
      name: 'Directory person ' + n,
      role: n === 50 ? ('ADMIN' as const) : ('USER' as const),
      status: n === 50 ? ('INVITED' as const) : ('ACTIVE' as const),
      createdAt: directory.createdAt,
      authVersion: 1,
    })),
  );
  fixture.github.push(fixture.repo, { [manifestPath]: JSON.stringify(directory) });
  await current.reload();
  await expect(current.getByRole('heading', { name: 'People', exact: true })).toBeVisible();
  for (const filter of ['Search people', 'Status', 'Role']) {
    const control = current.getByLabel(filter, { exact: true });
    await current.getByRole('button', { name: 'Next page', exact: true }).click();
    await expect(current.getByText('Page 2', { exact: true })).toBeVisible();
    if (filter === 'Search people') await control.fill('pager-50');
    else await control.selectOption(filter === 'Status' ? 'INVITED' : 'ADMIN');
    await expect(current.getByText('Page 1', { exact: true })).toBeVisible();
    await expect(current.getByText('@pager-50', { exact: true })).toBeVisible();
    if (filter === 'Search people') await control.fill('');
    else await control.selectOption('');
    await expect(current.getByRole('button', { name: 'Next page', exact: true })).toBeEnabled();
  }
  fixture.github.push(fixture.repo, { [manifestPath]: manifestBeforePaging });
  await current.reload();
  await expect(current.getByRole('heading', { name: 'People', exact: true })).toBeVisible();
  mark('People directory filters reset pagination instead of hiding matching accounts');
  const peopleIcon = current
    .getByRole('navigation', { name: 'Organization navigation' })
    .getByRole('link', { name: 'People', exact: true })
    .locator('svg');
  await expect(peopleIcon.locator('circle')).toHaveAttribute('cy', '5');
  const danaContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    hasTouch: true,
  });
  const dana = await danaContext.newPage();
  attach(dana);
  await current.getByRole('button', { name: 'Copy sign-in link', exact: true }).click();
  const linkDialog = current.getByRole('dialog', { name: 'Share Clara’s sign-in link' });
  await expect(linkDialog.getByLabel('Clara sign-in link')).toHaveValue(origin + '/');
  await expect(linkDialog).toContainText('the link does not grant workspace or project access');
  await linkDialog.getByRole('button', { name: 'Done', exact: true }).click();
  await current.getByRole('button', { name: 'Add user', exact: true }).click();
  await shot(current, '08c_org_add_user_empty');
  await current.getByLabel('GitHub username').fill('directory-invite');
  await expect(current.getByLabel('Initial project (optional)')).toHaveCount(0);
  await shot(current, '08d_org_add_user_before_submit');
  const directoryInvite = current.getByRole('dialog', { name: 'Add user' });
  await directoryInvite.getByRole('button', { name: 'Add user', exact: true }).click();
  await expect(directoryInvite).toHaveCount(0);
  await expect(linkDialog.getByLabel('Clara sign-in link')).toHaveValue(origin + '/');
  await shot(current, '08e_org_add_user_share_link_after_submit');
  await linkDialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(current.getByRole('row').filter({ hasText: '@directory-invite' })).toContainText(
    'INVITED',
  );
  await auth(dana, 'dana');
  await expect(dana.getByRole('link', { name: 'Learning', exact: true })).toHaveCount(0);
  await expect(dana.getByText('No projects assigned yet', { exact: true })).toBeVisible();
  await expect(dana.getByRole('link', { name: 'People', exact: true })).toHaveCount(0);
  await shot(dana, '08b_mobile_first_signin_unassigned');
  await current.reload();
  await current.getByLabel('Search people', { exact: true }).fill('dana');
  const danaDirectory = current.getByRole('row').filter({ hasText: '@dana' });
  await expect(danaDirectory).toHaveCount(1);
  await expect(danaDirectory.getByText('ACTIVE', { exact: true })).toBeVisible();
  await expect(danaDirectory.getByText('USER', { exact: true })).toBeVisible();
  await expect(danaDirectory.getByRole('cell', { name: '0', exact: true })).toBeVisible();
  await shot(current, '09_org_directory_automatically_registered_user');
  await open(dana, '/#/account', 'My account');
  await expect(dana.getByRole('heading', { name: 'Recent sign-ins' })).toBeVisible();
  await expect(dana.getByText('Signed in', { exact: true }).first()).toBeVisible();
  await shot(dana, '11c_mobile_account_signin_history');
  await open(dana, '/#/workspaces', 'Workspaces');
  await expect(dana.getByText('No projects assigned yet', { exact: true })).toBeVisible();
  await grant(learning, ai, 'dana', '11d');
  await dana.getByRole('button', { name: 'Refresh access' }).click();
  await expect(dana.getByRole('link', { name: 'Learning', exact: true })).toBeVisible();
  await expect(dana.getByRole('link', { name: 'Personal', exact: true })).toHaveCount(0);
  await shot(dana, '11e_same_session_refreshed_with_granted_project');
  mark(
    'First GitHub sign-in creates an unassigned Person, then refresh shows the explicit project grant without reauthentication',
  );
  await open(current, '/#/organization/people', 'People');
  await current
    .locator('tr')
    .filter({ hasText: '@alice' })
    .getByRole('link', { name: 'Manage' })
    .click();
  await expect(current.getByRole('heading', { name: 'Alice', exact: true })).toBeVisible();
  await current.getByRole('button', { name: 'Grant access', exact: true }).click();
  await shot(current, '12_org_grant_empty');
  await current.getByLabel('Workspace or project').selectOption(api(learning, ai));
  await shot(current, '13_org_grant_filled');
  await current
    .getByRole('dialog', { name: 'Grant access' })
    .getByRole('button', { name: 'Grant access' })
    .click();
  await expect(current.getByRole('dialog', { name: 'Grant access' })).toHaveCount(0);
  await expect(
    current.getByRole('link', { name: 'Learning / AI Engineer', exact: true }),
  ).toBeVisible();
  await shot(current, '14_org_grant_saved');
  await grant(personal, maya, 'alice', '15');
  mark('Invitation and both central and project People grant flows confirmed');
  await open(dana, '/#/workspaces', 'Workspaces');
  await expect(dana.getByRole('link', { name: 'Learning', exact: true })).toBeVisible();
  await expect(dana.getByRole('link', { name: 'Personal', exact: true })).toHaveCount(0);
  await shot(dana, '15b_invited_user_accepted_only_granted_scope');
  await open(dana, url(personal, maya), 'Workspace access denied');
  await expect(
    dana.getByText('You don’t have access to this workspace.', { exact: true }),
  ).toBeVisible();
  await expect(dana.getByText('Personal', { exact: true })).toHaveCount(0);
  await shot(dana, '15c_mobile_sibling_workspace_denied');
  const returnHome = dana.getByRole('link', { name: 'Return to home page', exact: true });
  await expect(returnHome).toHaveAttribute('href', '/');
  await returnHome.click();
  await expect(dana.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible();
  const chenContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'light',
  });
  const chen = await chenContext.newPage();
  attach(chen);
  await auth(chen, 'chen');
  await expect(chen.getByText('No projects assigned yet', { exact: true })).toBeVisible();
  await shot(chen, '15d_unassigned_user_empty');
  await chenContext.close();
  mark('Invited user activates; unrelated scope denied; unassigned user sees empty chooser');
  await open(current, '/#/organization/teams', 'Teams');
  await current.getByRole('button', { name: 'Create team' }).click();
  await current.getByLabel('Team name').fill('Team A');
  await current.getByLabel('Description').fill('Synthetic AI team');
  await shot(current, '16_team_before_submit');
  await current.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(current.getByRole('dialog', { name: 'Create team' })).toHaveCount(0);
  await current.getByRole('link', { name: 'Team A', exact: true }).click();
  await expect(current.getByRole('heading', { name: 'Team A' })).toBeVisible();
  await current.getByRole('button', { name: 'Add team member' }).click();
  await current.getByLabel('Person', { exact: true }).selectOption(fixture.aliceId);
  await current.getByLabel('Effective from').fill('2026-10-01');
  await shot(current, '17_team_member_before_submit');
  await current.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(current.getByRole('dialog', { name: 'Add team member' })).toHaveCount(0);
  await expect(current.getByText('@alice', { exact: true })).toBeVisible();
  await shot(current, '18_team_membership');
  await open(current, '/#/organization/people/' + fixture.aliceId, 'Alice');
  await expect(current.getByRole('link', { name: 'Team A', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await shot(current, '18b_person_reporting_team');

  const teamBRecord = await raw(context, '/api/organization/teams', 'POST', {
    name: 'Team B',
    description: 'Synthetic backend team',
  });
  const bId = teamBRecord.id ?? teamBRecord.team?.id;
  await raw(context, '/api/organization/teams/' + bId + '/members/' + fixture.ownerId, 'POST', {
    from: '2026-10-01',
    primary: true,
  });
  const aliceContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'light',
  });
  const alice = await aliceContext.newPage();
  attach(alice);
  await auth(alice, 'alice');
  await expect(alice.getByRole('link', { name: 'People', exact: true })).toHaveCount(0);
  await expect(alice.getByRole('button', { name: 'Create workspace' })).toHaveCount(0);
  await shot(alice, '19_user_workspace_chooser');
  await open(alice, url(learning, ai), 'Home');
  await expect(alice.locator('.project-name').first()).toHaveText('AI Engineer');
  await alice.getByRole('button', { name: 'Add ticket', exact: true }).click();
  await shot(alice, '20_ticket_new_empty');
  await alice.getByLabel('Title', { exact: true }).fill('Synthetic Python exercise');
  await alice.getByLabel('Time estimate').fill('6h');
  await shot(alice, '21_ticket_new_filled');
  await alice
    .getByRole('dialog', { name: 'New ticket' })
    .getByRole('button', { name: 'Add ticket' })
    .click();
  await expect(alice.getByRole('heading', { name: 'Work log', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await shot(alice, '22_ticket_saved');
  await open(alice, url(learning, ai, 'time'), 'Time tracking');
  await expect(alice.getByRole('heading', { name: 'Monthly calendar' })).toBeVisible({
    timeout: 20000,
  });
  await alice.getByLabel('Choose month').fill('2026-10');
  await alice.getByLabel('Choose month').blur();
  await alice.getByRole('button', { name: /^2026-10-01 / }).click();
  await expect(alice.locator('.time-kpis')).toContainText('0m');
  await shot(alice, '23_month_empty');
  await alice.getByRole('button', { name: 'Add time', exact: true }).click();
  await expect(alice.getByRole('dialog', { name: 'Log time' })).toBeVisible();
  await shot(alice, '24_worklog_empty');
  await alice.getByLabel('Ticket', { exact: true }).selectOption('AIENG-1');
  await alice.getByLabel('Duration', { exact: true }).fill(String(expectedEntries[0]?.minutes));
  await alice.getByLabel('Note', { exact: true }).fill('Synthetic exercise only');
  await shot(alice, '25_worklog_filled_before_submit');
  await alice.getByRole('button', { name: 'Save time', exact: true }).click();
  await expect(alice.getByText('Synthetic exercise only', { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await shot(alice, '26_worklog_saved');
  mark('Regular user creates and logs a work item; admin creation is hidden');
  for (const [i, { date, minutes }] of expectedEntries.entries()) {
    if (i === 0) continue;
    const ctx = i < 12 ? aliceContext : context;
    const ticket = await raw(
      ctx,
      '/api/ops/ticket.create',
      'POST',
      { title: 'Synthetic task ' + (i + 1), estimate_minutes: 360 },
      ai.slug,
    );
    await raw(
      ctx,
      '/api/ops/worklog.add',
      'POST',
      {
        ticket: ticket.ticket.id,
        date,
        minutes,
        note: 'Synthetic work',
        request_id: crypto.randomUUID(),
      },
      ai.slug,
    );
  }
  await open(current, '/#/organization/effort', 'Organization effort');
  await current.getByLabel('Month', { exact: true }).fill('2026-10');
  await current.getByLabel('Group by').selectOption('team');
  await current.getByRole('button', { name: 'Apply filters' }).click();
  await expect(current.locator('.org-metrics')).toContainText(fmt(totalMinutes), {
    timeout: 20000,
  });
  await expect(current.locator('.org-table').first()).toContainText(fmt(teamA));
  await expect(current.locator('.org-table').first()).toContainText(fmt(teamB));
  await shot(current, '27_organization_team_effort_seeded');
  await current.locator('.org-content').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await shot(current, '27b_effort_daily_weekly_and_items');
  await current.locator('.org-content').evaluate((el) => (el.scrollTop = 0));
  const report = await raw(context, '/api/organization/effort?month=2026-10&groupBy=team');
  expect(report.totalMinutes).toBe(totalMinutes);
  expect(report.days).toEqual(expectedDays);
  expect(report.weeks).toEqual(expectedWeeks);
  expect(
    report.items.map((row: { ticketId: string; minutes: number }) => ({
      ticketId: row.ticketId,
      minutes: row.minutes,
    })),
  ).toEqual(expectedEntries.map(({ ticketId, minutes }) => ({ ticketId, minutes })));
  expect(report.distinctItems).toBe(22);
  await current.getByRole('link', { name: 'Team A', exact: true }).first().click();
  await expect(current.getByRole('heading', { name: 'Team effort', exact: true })).toBeVisible();
  await expect(current.locator('.org-metrics')).toContainText(fmt(teamA));
  await shot(current, '28_team_effort_drilldown');
  await open(current, url(learning, ai, 'time'), 'Time tracking');
  await current.getByRole('button', { name: 'Team effort', exact: true }).click();
  await expect(current.getByRole('heading', { name: 'Team effort', exact: true })).toBeVisible();
  await current.getByLabel('Month', { exact: true }).fill('2026-10');
  await current.getByRole('button', { name: 'Apply filters' }).click();
  await expect(current.locator('.org-metrics')).toContainText(fmt(totalMinutes));
  await shot(current, '29_project_team_effort');
  await current.getByRole('button', { name: 'Monthly', exact: true }).click();
  await current.getByLabel('Choose month').fill('2026-10');
  await current.getByLabel('Choose month').blur();
  await expect(current.locator('.time-kpis')).toContainText(fmt(totalMinutes));
  for (const { date, minutes, ticketId } of expectedEntries) {
    const day = current.getByRole('button', { name: date + ' ' + fmt(minutes), exact: true });
    await expect(day).toBeVisible();
    await expect(day).toContainText(ticketId + ' · ' + fmt(minutes));
  }
  await expect(current.locator('.time-week-total')).toHaveText(
    expectedWeeks.map(({ minutes }) => fmt(minutes)),
  );
  await shot(current, '29b_desktop_month_seeded');
  await current.reload();
  await current.getByLabel('Choose month').fill('2026-10');
  await current.getByLabel('Choose month').blur();
  await expect(current.locator('.time-kpis')).toContainText(fmt(totalMinutes));
  await shot(current, '29b_desktop_month_after_refresh');
  await current
    .getByRole('button', {
      name: '2026-10-01 ' + fmt(expectedEntries[0]?.minutes ?? 0),
      exact: true,
    })
    .click();
  await current.getByRole('button', { name: 'Weekly', exact: true }).click();
  await expect(current.locator('.time-week tfoot td').last()).toHaveText(
    fmt(expectedWeeks[0]?.minutes ?? 0),
  );
  await shot(current, '29c_desktop_weekly');
  await current.getByRole('button', { name: 'Work logs', exact: true }).click();
  await expect(current.locator('.time-logs')).toBeVisible();
  await shot(current, '29d_worklogs_admin');
  // Admin correction of another person's entry with explicit reason, preserving original amount.
  await current
    .locator('.time-logs tr')
    .filter({ hasText: 'Alice' })
    .first()
    .getByRole('button', { name: 'Edit', exact: true })
    .click();
  await expect(current.getByRole('dialog', { name: 'Correct time' })).toBeVisible();
  await shot(current, '29e_cross_author_correction_empty');
  await current.getByLabel('Correction reason').fill('Synthetic QA correction; unchanged duration');
  await shot(current, '29f_cross_author_correction_filled');
  await current.getByRole('button', { name: 'Save correction' }).click();
  await expect(current.getByRole('dialog', { name: 'Correct time' })).toHaveCount(0);
  await shot(current, '29g_cross_author_correction_saved');
  await open(alice, url(learning, ai, 'time'), 'Time tracking');
  await alice.getByRole('button', { name: 'My effort', exact: true }).click();
  await expect(alice.getByRole('heading', { name: 'My effort', exact: true })).toBeVisible();
  await alice.getByLabel('Month', { exact: true }).fill('2026-10');
  await alice.getByRole('button', { name: 'Apply filters' }).click();
  await expect(alice.locator('.org-metrics')).toContainText(fmt(teamA));
  await expect(alice.locator('.org-metrics')).not.toContainText(fmt(totalMinutes));
  await shot(alice, '30_user_my_effort_only');
  mark(
    '22 seeded effort entries reconcile at day, Monday week, month, project task and team levels; own-only scope',
  );
  await open(alice, '/#/account', 'My account');
  await alice.getByRole('button', { name: 'Create credential' }).click();
  await alice.getByLabel('Project', { exact: true }).selectOption(ai.id);
  await alice.getByLabel('Credential label').fill('Synthetic read-only agent');
  await shot(alice, '31_mcp_credential_before_submit');
  await alice.getByRole('dialog').getByRole('button', { name: 'Create credential' }).click();
  await expect(alice.getByRole('dialog', { name: 'Save your MCP credential' })).toBeVisible({
    timeout: 20000,
  });
  await shot(alice, '32_mcp_credential_shown_once_redacted', true);
  await alice.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(alice.getByText('Synthetic read-only agent', { exact: true })).toBeVisible();
  await shot(alice, '33_mcp_credentials');
  await alice.getByRole('button', { name: 'Revoke', exact: true }).click();
  await shot(alice, '34_mcp_revoke_before_submit');
  await alice.getByRole('button', { name: 'Revoke credential' }).click();
  await expect(alice.getByText('Revoked', { exact: true })).toBeVisible();
  await shot(alice, '35_mcp_revoked');
  mark('Scoped MCP UI creates and revokes credential; screenshot redacts secret');
  await open(current, '/#/organization', 'Organization overview');
  await shot(current, '36_org_overview');
  await open(current, '/#/organization/access', 'Access management');
  await shot(current, '37_access');
  await open(current, '/#/organization/audit', 'Audit history');
  await shot(current, '38_audit');
  await open(current, '/#/organization/settings', 'Organization settings');
  await shot(current, '39_settings');
  handler = make();
  await current.reload();
  await expect(current.getByRole('heading', { name: 'Organization settings' })).toBeVisible();
  await open(current, '/#/workspaces', 'Workspaces');
  for (const width of [320, 390, 768, 1024, 1440]) {
    await current.setViewportSize({ width, height: 844 });
    expect(await current.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await shot(current, '40_chooser_' + width);
  }
  await current.setViewportSize({ width: 390, height: 844 });
  await current.getByRole('button', { name: 'Open navigation' }).click();
  await shot(current, '41_mobile_nav');
  await current.getByRole('button', { name: 'Dark theme' }).click();
  await shot(current, '42_mobile_dark_nav');
  await current.keyboard.press('Escape');
  await shot(current, '43_mobile_dark_chooser');
  await open(current, '/#/organization/people', 'People');
  expect(await current.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
  await shot(current, '44_mobile_people');
  await open(current, url(learning, ai, 'time'), 'Time tracking');
  await expect(current.getByRole('heading', { name: 'Monthly calendar' })).toBeVisible();
  await current.getByLabel('Choose month').fill('2026-10');
  await current.getByLabel('Choose month').blur();
  await expect(current.locator('.time-kpis')).toContainText(fmt(totalMinutes));
  expect(await current.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
  await shot(current, '45_mobile_month_seeded');
  await current.getByRole('button', { name: 'Add time', exact: true }).click();
  await shot(current, '46_mobile_add_time');
  await current.getByRole('button', { name: 'Cancel', exact: true }).click();
  mark('Cold handler persisted org data; responsive widths and dark mode screenshots');
  // Exercise the actual roster controls; fixture-only requests establish independent access.
  const roster = (page: Page, login: string) =>
    page.getByRole('row').filter({ has: page.getByText('@' + login, { exact: true }) });
  const editRole = (row: ReturnType<typeof roster>) =>
    row.getByRole('button', { name: 'Edit role', exact: true });
  const removeMember = (row: ReturnType<typeof roster>) =>
    row.getByRole('button', { name: 'Remove from project', exact: true });
  await open(current, url(learning, ai, 'members'), 'Project people');
  const aliceRow = roster(current, 'alice');
  const ownerRow = roster(current, 'owner');
  const roleDialog = current.getByRole('dialog');
  await expect(ownerRow).toBeVisible();
  await expect(editRole(ownerRow)).toHaveCount(0);
  await expect(removeMember(ownerRow)).toHaveCount(0);
  await current.setViewportSize({ width: 1440, height: 1000 });
  await shot(current, '47_desktop_project_roster');
  await current.setViewportSize({ width: 390, height: 844 });
  expect(await current.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
  await shot(current, '47a_mobile_project_roster');
  await editRole(aliceRow).click();
  await expect(roleDialog.getByLabel('Role', { exact: true })).toHaveValue('MEMBER');
  await roleDialog.getByLabel('Role', { exact: true }).selectOption('MANAGER');
  await shot(current, '47b_mobile_edit_role_before_submission');
  await roleDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await editRole(aliceRow).click();
  await expect(roleDialog.getByLabel('Role', { exact: true })).toHaveValue('MEMBER');
  await roleDialog.getByLabel('Role', { exact: true }).selectOption('MANAGER');
  await roleDialog.getByRole('button', { name: 'Save role', exact: true }).click();
  await expect(roleDialog).toHaveCount(0);
  await expect(aliceRow.getByText('MANAGER', { exact: true })).toBeVisible();
  await shot(current, '47c_mobile_edit_role_saved');

  await open(alice, url(learning, ai, 'members'), 'Project people');
  const aliceManagerRow = roster(alice, 'alice');
  await expect(aliceManagerRow).toBeVisible();
  await expect(removeMember(aliceManagerRow)).toHaveCount(0);
  await expect(editRole(aliceManagerRow)).toHaveCount(0);
  await expect(removeMember(roster(alice, 'dana'))).toBeVisible();
  await expect(editRole(roster(alice, 'dana'))).toHaveCount(0);
  const projectRoster = await raw(context, api(learning, ai) + '/members');
  const danaId = projectRoster.members.find(
    (member: { login: string }) => member.login === 'dana',
  )?.id;
  const aliceActor = projectRoster.members.find(
    (member: { login: string }) => member.login === 'alice',
  )?.actor;
  expect(danaId).toBeTruthy();
  expect(aliceActor).toBeTruthy();
  await raw(context, api(learning, ai) + '/members/' + danaId, 'PUT', {
    role: 'MANAGER',
  });
  await alice.reload();
  await expect(roster(alice, 'dana').getByText('MANAGER', { exact: true })).toBeVisible();
  await expect(removeMember(roster(alice, 'dana'))).toHaveCount(0);
  await raw(context, api(learning, ai) + '/members/' + danaId, 'PUT', { role: 'MEMBER' });
  await raw(context, '/api/workspaces/' + learning.id + '/members/' + danaId, 'PUT', {
    role: 'MANAGER',
  });
  await current.reload();
  const danaRow = roster(current, 'dana');
  await expect(danaRow.getByText('MANAGER', { exact: true })).toBeVisible();
  await editRole(danaRow).click();
  await expect(roleDialog.getByLabel('Role', { exact: true })).toHaveValue('MEMBER');
  await roleDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await removeMember(danaRow).click();
  await roleDialog.getByRole('button', { name: 'Remove access', exact: true }).click();
  await expect(roleDialog).toHaveCount(0);
  await expect(danaRow.getByText('From workspace role', { exact: true })).toBeVisible();
  await expect(removeMember(danaRow)).toHaveCount(0);
  await open(dana, url(learning, ai, 'board'), 'Board');
  await danaContext.close();
  mark(
    'Project People edits direct roles, cancels changes, protects owner/manager roles, and preserves inherited access',
  );

  await raw(
    context,
    '/api/ops/ticket.assign',
    'POST',
    { id: 'AIENG-1', assignee: aliceActor },
    ai.slug,
  );
  const getTicket = () => raw(context, '/api/ops/ticket.get', 'POST', { id: 'AIENG-1' }, ai.slug);
  const originalTicket = await getTicket();
  expect(originalTicket.ticket.assignee).toBe(aliceActor);
  // Revocation while Alice has project open: a new native read must not retain stale board.
  await open(alice, url(learning, ai, 'board'), 'Board');
  await removeMember(aliceRow).click();
  await roleDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(removeMember(aliceRow)).toBeVisible();
  await expect(alice.getByRole('heading', { name: 'Board', exact: true })).toBeVisible();
  await removeMember(aliceRow).click();
  await shot(current, '47d_mobile_remove_before_submission');
  await roleDialog.getByRole('button', { name: 'Remove access', exact: true }).click();
  await expect(aliceRow).toHaveCount(0);
  await shot(current, '47e_mobile_remove_confirmed');
  await expect(alice.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible({
    timeout: 30000,
  });
  await shot(alice, '47_revoked_user_returned_to_chooser');
  await open(alice, url(learning, ai, 'board'), 'Workspace access denied');
  await shot(alice, '48_revoked_deep_link_denied');
  await open(alice, url(personal, maya, 'board'), 'Board');
  const remainingTicket = await getTicket();
  expect(remainingTicket.ticket.assignee).toBe(aliceActor);
  const retainedEffort = await raw(context, '/api/organization/effort?month=2026-10&groupBy=team');
  expect(retainedEffort.totalMinutes).toBe(totalMinutes);
  expect(retainedEffort.items).toEqual(report.items);
  mark(
    'Confirmed removal closes project, denies its deep link, and retains other access, assignments, and time',
  );
  const editAccess = current.getByRole('button', { name: 'Edit access', exact: true });
  const accessDialog = current.getByRole('dialog', { name: 'Edit access', exact: true });
  await open(current, '/#/organization/people', 'People');
  await roster(current, 'alice').getByRole('link', { name: 'Manage' }).click();
  await expect(current.getByRole('heading', { name: 'Alice', exact: true })).toBeVisible();
  await current.setViewportSize({ width: 1440, height: 1000 });
  await expect(editAccess).toBeVisible();
  await editAccess.click();
  await expect(accessDialog.getByLabel('Organization role')).toHaveValue('USER');
  const openProjects = async () => {
    if (!(await accessDialog.getByLabel('Search projects').isVisible())) {
      await accessDialog.locator('summary').filter({ hasText: 'Projects' }).click();
    }
  };
  await openProjects();
  const aiAccess = accessDialog.getByRole('checkbox', { name: 'Learning / AI Engineer' });
  const mayaAccess = accessDialog.getByRole('checkbox', { name: 'Personal / Maya AI' });
  await expect(aiAccess).not.toBeChecked();
  await expect(mayaAccess).toBeChecked();
  await shot(current, '50_desktop_org_access_editor');
  await accessDialog.getByLabel('Search projects').fill('Maya');
  await expect(aiAccess).toHaveCount(0);
  await expect(mayaAccess).toBeChecked();
  await accessDialog.getByLabel('Search projects').clear();
  await aiAccess.check();
  await mayaAccess.uncheck();
  await accessDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await editAccess.click();
  await openProjects();
  await expect(aiAccess).not.toBeChecked();
  await expect(mayaAccess).toBeChecked();

  await current.setViewportSize({ width: 390, height: 844 });
  expect(await current.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
  await accessDialog.getByLabel('Organization role').selectOption('ADMIN');
  await shot(current, '51_mobile_org_access_before_submit');
  await accessDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(accessDialog).toHaveCount(0);
  expect((await aliceContext.request.get(origin + '/api/organization/users')).status()).toBe(401);
  await aliceContext.clearCookies();
  await auth(alice, 'alice');
  await open(alice, '/#/organization/people', 'People');
  await roster(alice, 'owner').getByRole('link', { name: 'Manage' }).click();
  await expect(alice.getByRole('heading', { name: 'Sai Owner', exact: true })).toBeVisible();
  await expect(alice.getByRole('button', { name: 'Edit access', exact: true })).toHaveCount(0);

  await current.reload();
  await editAccess.click();
  await expect(accessDialog.getByLabel('Organization role')).toHaveValue('ADMIN');
  await accessDialog.getByLabel('Organization role').selectOption('USER');
  await openProjects();
  await aiAccess.check();
  await mayaAccess.uncheck();
  await shot(current, '52_mobile_org_role_and_grants_before_submit');
  await accessDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(accessDialog).toHaveCount(0);
  await current.reload();
  await editAccess.click();
  await openProjects();
  await expect(accessDialog.getByLabel('Organization role')).toHaveValue('USER');
  await expect(aiAccess).toBeChecked();
  await expect(mayaAccess).not.toBeChecked();
  await shot(current, '53_mobile_org_access_persisted');
  await accessDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await aliceContext.request.get(origin + '/api/organization/users')).status()).toBe(401);
  await aliceContext.clearCookies();
  await auth(alice, 'alice');
  await expect(alice.getByRole('link', { name: 'AI Engineer', exact: true })).toBeVisible();
  await alice.goto(origin + '/?proof=after-demotion' + url(learning, ai, 'board').slice(1));
  await expect(alice.getByRole('heading', { name: 'Board', exact: true }).first()).toBeVisible({
    timeout: 20000,
  });
  await open(alice, url(personal, maya, 'board'), 'Workspace access denied');
  expect((await getTicket()).ticket.assignee).toBe(aliceActor);
  const effortAfterAccessEdit = await raw(
    context,
    '/api/organization/effort?month=2026-10&groupBy=team',
  );
  expect(effortAfterAccessEdit.items).toEqual(report.items);
  mark(
    'Organization access editor lists and filters all projects, cancels, persists, grants/revokes, and preserves prior time',
  );
  await open(current, url(learning, ai, 'members'), 'Project people');
  await current.getByRole('button', { name: 'Add people', exact: true }).click();
  const projectAdd = current.getByRole('dialog', { name: 'Add people' });
  await projectAdd.getByLabel('GitHub login').fill('outsider');
  await projectAdd.getByRole('button', { name: 'Find account', exact: true }).click();
  await expect(projectAdd.getByRole('button', { name: 'Invite and grant access' })).toBeVisible();
  await shot(current, '54_mobile_project_invite_before_submit');
  await projectAdd.getByRole('button', { name: 'Invite and grant access' }).click();
  await expect(projectAdd).toHaveCount(0);
  const invitedRoster = roster(current, 'outsider');
  await expect(invitedRoster).toBeVisible();
  const shareInvite = current.getByRole('region', { name: 'Share the sign-in link' });
  const signin = shareInvite.getByLabel('Clara sign-in link');
  await expect(signin).toHaveValue(origin + '/');
  await expect(signin).not.toBeEditable();
  await expect(shareInvite.getByRole('button', { name: 'Copy sign-in link' })).toBeVisible();
  await shot(current, '55_mobile_project_invite_pending');
  await open(current, '/#/organization/people', 'People');
  const outsiderDirectoryRow = roster(current, 'outsider');
  await expect(outsiderDirectoryRow.getByText('INVITED', { exact: true })).toBeVisible();
  await shot(current, '56_mobile_organization_directory_pending_invite');
  await open(current, url(learning, ai, 'members'), 'Project people');
  await invitedRoster.getByRole('link', { name: 'Manage user', exact: true }).click();
  await editAccess.click();
  await expect(accessDialog).toBeVisible();
  await accessDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const outsiderContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const outsider = await outsiderContext.newPage();
  attach(outsider);
  await auth(outsider, 'outsider');
  await open(current, '/#/organization/people', 'People');
  await expect(outsiderDirectoryRow.getByText('ACTIVE', { exact: true })).toBeVisible();
  await shot(current, '57_mobile_organization_directory_after_activation');

  await open(outsider, url(learning, ai, 'board'), 'Board');
  await open(outsider, url(personal, maya, 'board'), 'Workspace access denied');
  await outsiderContext.close();
  mark('Project People invites a new GitHub user and grants only that project after sign-in');
  expect(errors).toEqual([]);
  writeFileSync(
    join(out, 'browser-results.json'),
    JSON.stringify(
      {
        checks: marks,
        errors,
        synthetic: true,
        effort: {
          seed,
          totalMinutes,
          teamA,
          teamB,
          entries: expectedEntries,
          days: expectedDays,
          weeks: expectedWeeks,
        },
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ marks, errors }));
} catch (e) {
  console.error(e);
  console.log(
    'current',
    current.url().split('?')[0],
    (
      await current
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(0, 1100),
    errors,
  );
  await shot(current, 'FAILED_current').catch(() => undefined);
  writeFileSync(
    join(out, 'browser-results.json'),
    JSON.stringify({ checks: marks, errors, failed: String(e) }, null, 2),
  );
  process.exitCode = 1;
} finally {
  await browser.close();
  server.closeAllConnections?.();
  server.close();
}
