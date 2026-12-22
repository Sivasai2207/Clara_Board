// Real local Clara handler; no network or production board required.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const repo = resolve(process.env.DEMO_DIR ?? '../ui-test-fixture');
const out = resolve(process.env.SCREEN_DIR ?? '../v12-proof/time-ui');
const cli = resolve(process.env.CLARA_CLI ?? 'dist/cli.js');
const env = {
  ...process.env,
  CLARA_HOME: join(repo, '.test-home'),
  CLARA_ACTOR: 'learner',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const direct = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, [cli, ...args, '--json'], { cwd: repo, env, encoding: 'utf8' }),
  );
mkdirSync(out, { recursive: true });
const child = spawn(process.execPath, [cli, 'serve', '--port', '0', '--json'], {
  cwd: repo,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser;
try {
  const link = await new Promise((ok, fail) => {
    let buf = '',
      err = '';
    const timer = setTimeout(() => fail(Error(`serve timeout ${err}`)), 20000);
    child.stderr.on('data', (b) => (err += b));
    child.stdout.on('data', (b) => {
      buf += b;
      try {
        const r = JSON.parse(buf);
        if (r.link) {
          clearTimeout(timer);
          ok(r.link);
        }
      } catch {}
    });
    child.on('exit', (v) => {
      clearTimeout(timer);
      fail(Error(`serve exited ${v} ${err}`));
    });
  });
  browser = await chromium.launch({
    executablePath: process.env.CLARA_CHROMIUM ?? '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'],
  });
  const errors = [];
  const shot = async (p, name) => {
    // Wait through native dialog entry transitions so proof actually shows the modal.
    await p.waitForTimeout(220);
    await p.screenshot({ path: join(out, `${name}.png`), fullPage: true, animations: 'disabled' });
  };
  async function open(p, month = '2026-12') {
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(link);
    await p.evaluate(() => (location.hash = '#/time'));
    await expect(p.getByRole('heading', { name: 'Monthly calendar' })).toBeVisible({
      timeout: 20000,
    });
    await p.getByLabel('Choose month').fill(month);
    await p.getByLabel('Choose month').blur();
  }
  const fmt = '116h 15m';
  for (const width of [2048, 1440, 1024, 768, 390, 320]) {
    for (const colorScheme of ['dark', 'light']) {
      const p = await browser.newPage({
        viewport: { width, height: width > 768 ? 1152 : 844 },
        colorScheme,
        deviceScaleFactor: 1,
      });
      await open(p);
      await expect(p.locator('.time-kpis')).toContainText('0m');
      if (process.env.BASELINE === '1') {
        await expect(p.getByRole('button', { name: 'Log time', exact: true })).toHaveCount(1);
        await expect(p.getByRole('button', { name: 'Add time', exact: true })).toHaveCount(1);
      } else {
        await expect(p.getByRole('button', { name: 'Add time', exact: true })).toHaveCount(1);
        await expect(p.getByRole('button', { name: 'Log time', exact: true })).toHaveCount(0);
        const box = await p.getByRole('button', { name: 'Add time', exact: true }).boundingBox();
        if (!box || box.x < 0 || box.x + box.width > width || box.y > 844 || box.width < 65)
          throw Error(`CTA clipped ${width} ${JSON.stringify(box)}`);
        if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth))
          throw Error(`Page overflow at ${width}`);
      }
      await shot(
        p,
        `${process.env.BASELINE === '1' ? 'before' : 'after'}_${width}_${colorScheme}_empty`,
      );
      await p.getByLabel('Choose month').fill('2026-10');
      await p.getByLabel('Choose month').blur();
      await expect(p.locator('.time-kpis')).toContainText(fmt);
      await expect(p.locator('.time-day-task')).toHaveCount(22);
      const weeks = await p.locator('.time-week-total').allTextContents();
      if (
        JSON.stringify(weeks) !==
        JSON.stringify(['13h', '27h 15m', '29h 45m', '24h 30m', '21h 45m'])
      )
        throw Error(`Week totals: ${JSON.stringify(weeks)}`);
      await shot(
        p,
        `${process.env.BASELINE === '1' ? 'before' : 'after'}_${width}_${colorScheme}_populated`,
      );
      if (process.env.BASELINE !== '1') {
        if (width <= 768) {
          await p.locator('.time-calendar-scroll').scrollIntoViewIfNeeded();
          await p.locator('.time-calendar-scroll').evaluate((el) => {
            el.scrollLeft = el.scrollWidth;
          });
          await shot(p, `after_${width}_${colorScheme}_calendar_week_totals_scroll`);
        }
        await p.getByRole('button', { name: 'Weekly', exact: true }).click();
        await expect(p.getByRole('heading', { name: 'Weekly timesheet' })).toBeVisible();
        await shot(p, `after_${width}_${colorScheme}_weekly`);
        if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth))
          throw Error(`Weekly page overflow at ${width}`);
      }
      await p.close();
    }
  }
  if (process.env.BASELINE === '1') {
    console.log('PASS baseline 24 screenshots; 116h15m and five week totals');
    process.exitCode = 0;
  } else {
    const p = await browser.newPage({
      viewport: { width: 1440, height: 1340 },
      colorScheme: 'dark',
    });
    await open(p, '2026-10');
    const initial = direct('time', 'report');
    const day = '2026-10-08';
    const existing = initial.logs.find((l) => l.date === day);
    await p.getByRole('button', { name: new RegExp(`^${day} `) }).click();
    await expect(p.locator('.time-selection')).toContainText('Thursday, October 8');
    await p.getByRole('button', { name: 'Add time', exact: true }).click();
    await expect(p.getByLabel('Study date')).toHaveValue(day);
    await shot(p, 'selected_day_empty_dialog');
    await p.getByLabel('Ticket', { exact: true }).selectOption(existing.ticket);
    const duration = p.getByRole('group', { name: 'Duration', exact: true });
    await duration.getByLabel('Hours', { exact: true }).selectOption('0');
    await duration.getByLabel('Minutes', { exact: true }).selectOption('25');
    await p.getByLabel('Note', { exact: true }).fill('v1.2 UI test');
    await shot(p, 'selected_day_filled_before_submit');
    await p.getByRole('button', { name: 'Save time', exact: true }).click();
    await expect(p.locator('.time-kpis')).toContainText('116h 40m');
    await expect(p.getByText('v1.2 UI test', { exact: true })).toBeVisible();
    await shot(p, 'selected_day_after_submit');
    await p.getByText('v1.2 UI test', { exact: true }).scrollIntoViewIfNeeded();
    await shot(p, 'selected_day_saved_work_log');
    // Delete only the test entry, not an existing fixture row.
    p.once('dialog', (d) => d.accept());
    await p
      .getByRole('row')
      .filter({ hasText: 'v1.2 UI test' })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(p.locator('.time-kpis')).toContainText(fmt);
    await p.getByRole('button', { name: 'Weekly', exact: true }).click();
    await p.getByRole('button', { name: new RegExp(`^${existing.ticket} ${day} `) }).click();
    await p.getByRole('button', { name: 'Add time', exact: true }).click();
    await expect(p.getByLabel('Study date')).toHaveValue(day);
    await expect(p.getByLabel('Ticket', { exact: true })).toHaveValue(existing.ticket);
    await shot(p, 'weekly_cell_selected_dialog');
    await p.keyboard.press('Escape');
    await expect(p.getByRole('dialog', { name: 'Log time' })).not.toBeVisible();
    await expect(p.getByRole('button', { name: 'Add time', exact: true })).toBeFocused();
    for (const tab of ['Overview', 'Work logs', 'Roadmap']) {
      await p.getByRole('button', { name: tab, exact: true }).click();
      await expect(p.getByRole('button', { name: 'Add time', exact: true })).toHaveCount(1);
      await shot(p, `tab_${tab.replaceAll(' ', '_')}`);
    }
    await p.getByRole('button', { name: 'Monthly', exact: true }).click();
    const future = new Date(`${initial.today}T00:00:00Z`);
    future.setUTCMonth(future.getUTCMonth() + 1, 1);
    await p.getByLabel('Choose month').fill(future.toISOString().slice(0, 7));
    await expect(p.getByRole('button', { name: 'Add time', exact: true })).toBeDisabled();
    await expect(
      p.getByText('Select today or a past date to add time', { exact: true }),
    ).toBeVisible();
    await shot(p, 'future_disabled');
    await p.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(p.getByRole('button', { name: 'Add time', exact: true })).toBeEnabled();
    if (direct('time', 'report').logs.length !== 22) throw Error('Canceled/deleted log remains');
    console.log(
      'PASS corrected toolbar/date/cell, future disabled, cancel/focus, 22 logs 116h15m, all week totals, 6 desktop/tablet/mobile sizes both themes, no page overflow.',
    );
  }
  if (errors.length) throw Error(errors.join(';'));
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  child.kill('SIGTERM');
}
