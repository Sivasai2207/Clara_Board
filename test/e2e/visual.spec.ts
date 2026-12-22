/**
 * Every view as it looks, compared with a baseline, in the light theme and the dark one, on a
 * desktop and on a phone (SPEC E1). A change to how a view looks fails here until the new look
 * is accepted with `npm run e2e -- --update-snapshots` and the new baselines are committed.
 *
 * Baselines are per system, as fonts are drawn differently on each (`screenshots/<system>/`).
 * What reads differently from one day to the next is hidden before comparing, keeping its
 * place, so a baseline taken today holds tomorrow; nothing else is.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './clara.js';
import { goTo, VIEWS } from './views.js';

/**
 * Dates and times. Hidden through the element's own style: a style sheet put on the page
 * (Playwright's `stylePath`) is refused by the page's content security policy.
 */
const DATES = [
  'time',
  'input[type="date"]',
  '.panel-dates',
  '.backlog-dates',
  '.chart-day',
  // The chart's date ticks; its value ticks, on the left, are set on the middle line.
  '.chart-tick:not([dominant-baseline])',
  // Insights: the window's days and the forecast's dates. The weekly bars too, as a window of
  // 28 days touches four weeks or five, by the day it ends on.
  '.insights-span',
  '.insights-odds .report-stat-value',
  '.insights-by',
  'svg.chart-plot path.insights-bar-mark',
  // The graph's line above the drawing: its forecast day, and the words it pushes along, as the
  // line keeps to the right. graph.spec.ts reads every word of it.
  '.graph-progress',
  // Home's sprint: the days it has left.
  '.ph-when',
].join(', ');

/**
 * What the replay says about its newest moment: how many moments there are, what was done at
 * the last and which tickets it touched. The sample board's commands run a fraction of a second
 * apart, and the log keeps time to the second, so how they fall into moments differs from one
 * run to the next. Taken out of the picture, so the rest keeps its place; replay.spec.ts checks
 * every one of them.
 */
/**
 * Dates that words beside them are laid out after. Hidden, a date still keeps its width, and the
 * width of "Nov 30 – Dec 13" is not that of "Dec 7 – Dec 20", so the sprint's tally beside it,
 * or the chart's centred readout around the week, would move from one day to the next. Each is
 * given the same words, still hidden, first.
 */
const SAME_WIDTH = ['.backlog-dates', '.chart-day'].join(', ');

const MOMENTS = [
  '.replay-position',
  '.replay-changes',
  '.replay-note',
  '.replay-ticket .chip',
].join(', ');

async function shoot(page: Page, name: string): Promise<void> {
  await page.evaluate(
    ([dates, sameWidth, moments]) => {
      for (const element of document.querySelectorAll<HTMLElement>(sameWidth)) {
        element.textContent = 'Jan 1 – Jan 14';
      }
      // The hidden time still occupies space beside the live caption ("just now" vs "1 min ago").
      for (const time of document.querySelectorAll('.card-live-time time'))
        time.textContent = 'just now';
      for (const element of document.querySelectorAll<HTMLElement | SVGElement>(dates)) {
        element.style.setProperty('visibility', 'hidden', 'important');
      }
      for (const element of document.querySelectorAll<HTMLElement>(moments)) {
        element.style.setProperty('display', 'none', 'important');
      }
      for (const element of document.querySelectorAll<HTMLElement>('.replay-changed')) {
        element.style.setProperty('border-color', 'var(--clara-border)', 'important');
      }
    },
    [DATES, SAME_WIDTH, MOMENTS] as const,
  );
  await expect(page).toHaveScreenshot(`${name}.png`);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`in the ${scheme} theme`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    });

    test('every view looks as it did', async ({ page, board }) => {
      await board.open(page);
      for (const view of VIEWS) {
        await goTo(page, view);
        await shoot(page, `desktop-${view.name}-${scheme}`);
      }
    });

    test.describe('on a phone', () => {
      test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

      test('the board, what needs you and a ticket look as they did', async ({ page, board }) => {
        await board.open(page);
        for (const view of VIEWS) {
          if (!['board', 'needs', 'ticket'].includes(view.name)) continue;
          await goTo(page, view);
          await shoot(page, `phone-${view.name}-${scheme}`);
        }
      });
    });
  });
}
