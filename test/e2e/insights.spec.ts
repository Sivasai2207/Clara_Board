/**
 * Insights (D7, D11): the window chosen and kept in the address, the charts read by keyboard
 * with their numbers in a table, the forecast and the agents, and the page following the board
 * as it changes. The sample board did all its work today: one ticket done, by a person.
 */
import { expect, seriousViolations, test } from './clara.js';

test('the window is chosen, kept in the address, and sets every part', async ({ page, board }) => {
  await board.open(page, 'board');
  await page.keyboard.press('g');
  await page.keyboard.press('n');
  await expect(page.locator('#clara-main')).toHaveAccessibleName('Insights');
  const done = page.locator('.report-stat').filter({ hasText: /^Done/ });
  await expect(done.locator('.report-stat-value')).toHaveText('1');
  await expect(done.locator('.insights-note')).toHaveText('0.3 a week, 2 points');
  await expect(page.getByRole('radio', { name: '28 days' })).toBeChecked();
  const forecast = page.getByRole('region', { name: 'Forecast' });
  await expect(forecast).toContainText('For sprint S1, Checkout: 5 tickets left.');
  await expect(forecast).toContainText('From the 1 ticket done in the last 28 days');

  await page.getByRole('radio', { name: '90 days' }).check();
  await expect(page).toHaveURL(/#\/insights\?days=90$/);
  await expect(forecast).toContainText('From the 1 ticket done in the last 90 days');
  await expect(page.getByRole('heading', { name: /^Agents/ })).toHaveText(
    'Agents the last 90 days',
  );
  // Weeks are drawn a column each once the days no longer fit.
  await expect(page.getByRole('figure', { name: 'Tickets by state' })).toContainText(
    'Each column is the end of a week.',
  );
  expect(await seriousViolations(page), 'insights over 90 days').toEqual([]);

  // A link keeps the window; one the view does not offer falls back to 28.
  await page.reload();
  await expect(page.getByRole('radio', { name: '90 days' })).toBeChecked();
  await page.evaluate(() => {
    location.hash = '#/insights?days=7';
  });
  await expect(page.getByRole('radio', { name: '28 days' })).toBeChecked();
  await page.getByRole('radio', { name: '14 days' }).check();
  await expect(page).toHaveURL(/#\/insights\?days=14$/);
  // The default window leaves the address bare.
  await page.getByRole('radio', { name: '28 days' }).check();
  await expect(page).toHaveURL(/#\/insights$/);
});

test('a chart is read with the arrow keys, and its numbers are a table', async ({
  page,
  board,
}) => {
  await board.open(page, 'insights');
  const weeks = page.getByRole('figure', { name: 'Done each week' });
  const readout = weeks.locator('.chart-readout');
  // At rest the readout names the week going. The window ends today, in UTC, so on a Sunday it
  // holds the whole week, and on any other day the week so far.
  const sunday = new Date().getUTCDay() === 0;
  await expect(readout).toContainText(
    sunday ? /Week of \d+ \w+ 2 points done/ : /Week of \d+ \w+, so far/,
  );
  await expect(readout).toContainText('2 points done');
  await weeks.getByRole('radio', { name: 'Tickets' }).check();
  await expect(readout).toContainText('1 ticket done');
  await weeks.getByRole('img').focus();
  await page.keyboard.press('Home');
  await expect(readout).toContainText('0 tickets done');
  await page.keyboard.press('End');
  await expect(readout).toContainText('1 ticket done');

  const flow = page.getByRole('figure', { name: 'Tickets by state' });
  await expect(flow.locator('.chart-readout')).toContainText(
    '4 to do 3 in progress 1 in review 1 done',
  );
  await flow.getByRole('img').focus();
  await page.keyboard.press('Home');
  // Four weeks back nothing had been written yet.
  await expect(flow.locator('.chart-readout')).toContainText(
    '0 to do 0 in progress 0 in review 0 done',
  );
  await flow.getByText('Show the numbers').click();
  const today = flow.getByRole('table').getByRole('row').last();
  await expect(today.getByRole('cell')).toHaveText(['4', '3', '1', '1']);
});

test('the page follows the board, and the agents are counted from their work', async ({
  page,
  board,
}) => {
  await board.open(page, 'insights');
  const agents = page.getByRole('region', { name: /^Agents/ });
  const claude = agents.getByRole('row', { name: /claude/ });
  await expect(claude.getByRole('cell')).toHaveText(['0 of 1', '–', '–', '0', '–', '–', '–']);
  await expect(agents.getByRole('row', { name: /codex/ })).toHaveCount(0);

  // A person approves what claude handed in; the page counts it without a reload.
  board.clara(['approve', 'PAY-8'], 'ada');
  await expect(claude.getByRole('cell').first()).toHaveText('1 of 1');
  await expect(claude.getByRole('cell').nth(1)).toHaveText('100% (1 of 1)');
  const done = page.locator('.report-stat').filter({ hasText: /^Done/ });
  await expect(done.locator('.report-stat-value')).toHaveText('2');
});
