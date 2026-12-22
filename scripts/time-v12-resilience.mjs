import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const root = resolve(process.env.DEMO_DIR ?? '../ui-test-december'),
  cli = resolve('dist/cli.js'),
  out = resolve(process.env.SCREEN_DIR ?? '../v12-proof/time-ui');
mkdirSync(out, { recursive: true });
const width = Number(process.env.MOBILE_WIDTH ?? 390);
const env = {
  ...process.env,
  CLARA_HOME: join(root, '.test-home'),
  CLARA_ACTOR: 'learner',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const direct = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, [cli, ...args, '--json'], { cwd: root, env, encoding: 'utf8' }),
  );
let child, browser;
async function start() {
  child = spawn(process.execPath, [cli, 'serve', '--port', '0', '--json'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((ok, fail) => {
    let b = '',
      e = '';
    const t = setTimeout(() => fail(Error(e)), 12000);
    child.stderr.on('data', (v) => (e += v));
    child.stdout.on('data', (v) => {
      b += v;
      try {
        const j = JSON.parse(b);
        if (j.link) {
          clearTimeout(t);
          ok(j.link);
        }
      } catch {}
    });
  });
}
async function stop() {
  const old = child;
  old.kill('SIGTERM');
  await new Promise((r) => old.once('exit', r));
  child = null;
}
const existing = direct('time', 'report').timer;
if (existing)
  direct(
    'timer',
    'discard',
    '--id',
    existing.id,
    '--confirm',
    '--request-id',
    `resilience-preflight-${Date.now()}`,
  );
try {
  let url = await start();
  browser = await chromium.launch({
    executablePath: process.env.CLARA_CHROMIUM ?? '/tmp/chromium',
    args: ['--no-sandbox', '--no-proxy-server'],
  });
  let context = await browser.newContext({
    viewport: { width, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  let page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => (location.hash = '#/ticket/STUDY-2'));
  await page.getByRole('button', { name: 'Start timer', exact: true }).tap();
  await expect(page.locator('.header').getByRole('button', { name: 'Stop timer' })).toBeVisible();
  const timer = direct('time', 'report').timer;
  // actual restart with active timer, not merely a restart after finalization
  await context.close();
  await stop();
  url = await start();
  context = await browser.newContext({
    viewport: { width, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => (location.hash = '#/time'));
  await expect(page.locator('.header').getByRole('button', { name: 'Stop timer' })).toBeVisible();
  expect(direct('time', 'report').timer.id).toBe(timer.id);
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
    throw Error(`Mobile viewport overflow with timer at ${width}`);
  await page.waitForTimeout(220);
  await page.screenshot({
    path: join(out, `Mobile_${width}_Active_Timer_After_Server_Restart.png`),
    animations: 'disabled',
  });
  await page.locator('.header').getByRole('button', { name: 'Stop timer' }).tap();
  await expect(page.getByRole('dialog', { name: 'Review stopped timer' })).toBeVisible();
  await expect(
    page
      .getByRole('group', { name: 'Duration', exact: true })
      .getByRole('combobox', { name: 'Hours' }),
  ).toBeVisible();
  await expect(
    page
      .getByRole('group', { name: 'Duration', exact: true })
      .getByRole('combobox', { name: 'Minutes' }),
  ).toBeVisible();
  await page.waitForTimeout(220);
  const save = await page.getByRole('button', { name: 'Save time', exact: true }).boundingBox();
  if (!save || save.width < 60 || save.x + save.width > width)
    throw Error('Mobile timer review Save clipped');
  await page.screenshot({
    path: join(out, `Mobile_${width}_Timer_Review.png`),
    animations: 'disabled',
  });
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Discard', exact: true }).tap();
  await expect(
    page.locator('.header').getByRole('button', { name: 'Review', exact: true }),
  ).toHaveCount(0);
  expect(direct('time', 'report').logs.length).toBe(6);
  const future = new Date(`${direct('time', 'report').today}T00:00:00Z`);
  future.setUTCMonth(future.getUTCMonth() + 1, 1);
  await page.getByLabel('Choose month').fill(future.toISOString().slice(0, 7));
  await expect(page.getByRole('button', { name: 'Add time', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Today', exact: true }).tap();
  await page.getByRole('button', { name: 'Add time', exact: true }).tap();
  await expect(page.getByRole('dialog', { name: 'Log time' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Log time' })).toHaveCount(0);
  expect(direct('time', 'report').logs.length).toBe(6);
  await page.getByRole('button', { name: 'Add time', exact: true }).tap();
  await page.getByLabel('Ticket', { exact: true }).selectOption('STUDY-2');
  await page.getByLabel('Study date', { exact: true }).fill('2026-12-21');
  const duration = page.getByRole('group', { name: 'Duration', exact: true });
  await duration.getByLabel('Hours', { exact: true }).selectOption('0');
  await duration.getByLabel('Minutes', { exact: true }).selectOption('5');
  await page.getByLabel('Note', { exact: true }).fill('=1+1');
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Save time', exact: true }).tap();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(duration.getByLabel('Hours', { exact: true })).toHaveValue('0');
  await expect(duration.getByLabel('Minutes', { exact: true })).toHaveValue('5');
  await expect(page.getByLabel('Note', { exact: true })).toHaveValue('=1+1');
  expect(direct('time', 'report').logs.length).toBe(6);
  await page.waitForTimeout(220);
  await page.screenshot({
    path: join(out, `Mobile_${width}_Offline_Retains_Input.png`),
    animations: 'disabled',
  });
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Save time', exact: true }).tap();
  await expect(page.getByRole('dialog', { name: 'Log time' })).toHaveCount(0);
  await expect.poll(() => direct('time', 'report').logs.length).toBe(7);
  await page.getByLabel('Choose month').fill('2026-12');
  await page.getByRole('button', { name: 'Work logs', exact: true }).tap();
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).tap();
  const csv = await dl;
  await csv.saveAs(join(out, `Formula_Escaping_${width}.csv`));
  if (!readFileSync(join(out, `Formula_Escaping_${width}.csv`), 'utf8').includes("'=1+1"))
    throw Error('CSV formula is not escaped');
  const l = direct('time', 'report').logs.find((x) => x.note === '=1+1');
  direct(
    'worklog',
    'delete',
    '--id',
    l.id,
    '--revision',
    l.revision,
    '--request-id',
    `resilience-delete-${Date.now()}`,
  );
  console.log(
    `PASS width ${width}: active timer survives server restart, discard does not count, future date disabled, Escape cancels, offline preserves form and retry writes once, CSV formula sample exported`,
  );
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (child) child.kill();
}
