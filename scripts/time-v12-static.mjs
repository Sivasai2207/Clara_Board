import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';

import { chromium, expect } from '@playwright/test';

const base = resolve(process.env.SNAPSHOT_DIR ?? '../ui-test-fixture/static-v12');
const out = resolve(process.env.SCREEN_DIR ?? '../v12-proof/time-ui');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const file = resolve(
      base,
      `.${decodeURIComponent(url.pathname)}${url.pathname.endsWith('/') ? 'index.html' : ''}`,
    );
    if (file !== base && !file.startsWith(`${base}/`)) throw Error('outside test fixture');
    const data = await readFile(file);
    res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});
let browser;
try {
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Expected a TCP fixture listener.');
  const site = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({
    executablePath: process.env.CLARA_CHROMIUM ?? '/tmp/chromium',
    headless: true,
    args: ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'],
  });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  let remoteRequests = 0;
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).origin === site) return r.continue();
    remoteRequests++;
    return r.abort();
  });
  await page.goto(site);
  await expect(page.locator('.connection-snapshot')).toBeAttached();
  await page.evaluate(() => {
    location.hash = '#/time';
  });
  await expect(page.getByRole('heading', { name: 'Monthly calendar' })).toBeVisible();
  await page.getByLabel('Choose month').fill('2026-10');
  await expect(page.locator('.time-kpis')).toContainText('116h 15m');
  await expect(page.getByRole('button', { name: 'Log time', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add time', exact: true })).toHaveCount(0);
  const day = page.getByRole('button', { name: /2026-10-01$/ });
  await expect(day.locator('strong')).toHaveText('6h 45m');
  await expect(day).toHaveAccessibleName(/6h 45m.*1 log/);
  await day.tap();
  await expect(day).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('heading', { name: /Thursday, October 1, 2026/ }).scrollIntoViewIfNeeded();
  await expect(
    page.getByText('Practice session: Python setup and virtual environments', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.getByText('Read-only time tracking', { exact: true })).toBeAttached();
  await page.waitForTimeout(220);
  await page.screenshot({
    path: join(out, 'Mobile_Read_Only_Snapshot.png'),
    animations: 'disabled',
  });
  if (remoteRequests !== 0) throw Error('Unexpected external request');
  console.log(
    'PASS: static export displays exact 116h 15m, log details, no mutation controls, no external requests',
  );
} finally {
  if (browser) await browser.close();
  server.close();
}
