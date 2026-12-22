/**
 * The board on a phone: 390 by 844, touch only. The views are behind a menu, a ticket opens
 * over everything, every control is at least 40 by 40 to a thumb, and axe still passes.
 */
import type { Page } from '@playwright/test';
import { expect, seriousViolations, test, ticketOnDisk, toasts } from './clara.js';

/**
 * Controls on screen whose reach is under 40 by 40, as lines to read. The reach is what a tap
 * at a point would hit, so a control drawn small with a larger invisible hit area (DESIGN.md:
 * "the extra as padding, not as visual size") passes, and one whose hit area a neighbour
 * covers does not.
 */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const reach = 40;
    const controls = document.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [tabindex="0"]',
    );
    const hits = (control: HTMLElement, x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      if (hit === null) return false;
      if (control.contains(hit)) return true;
      const label = hit.closest('label');
      return label !== null && (label.control === control || label.contains(control));
    };
    const small: string[] = [];
    for (const control of controls) {
      if (!control.checkVisibility() || control.closest('[inert]') !== null) continue;
      // A link inside a sentence is sized by the sentence (WCAG 2.5.8 lets it be).
      if (control.tagName === 'A' && control.closest('p, .prose') !== null) continue;
      const box = control.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      // Off screen, or under something else for now (a sheet, a sticky header): not reachable.
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || !hits(control, x, y)) continue;
      // A 40 by 40 square around the centre, just inside its edge, must all reach the control
      // (a neighbour may take the far edges of a wide one). Where the control is about the
      // reach in size, its own box is the reach, and a tap on its rounded corner misses it, so
      // corners are tested inside the curve: a radius r is clear 0.3r in from each side.
      const radius = Math.min(
        Number.parseFloat(getComputedStyle(control).borderTopLeftRadius) || 0,
        Math.min(box.width, box.height) / 2,
      );
      const half = (size: number, curve: number) =>
        size < reach ? reach / 2 - 1 : Math.min(reach / 2 - 1, size / 2 - 1 - curve);
      const dx = half(box.width, 0);
      const dy = half(box.height, 0);
      const cx = half(box.width, radius * 0.3 + 1);
      const cy = half(box.height, radius * 0.3 + 1);
      const edges: [number, number][] = [
        [x - cx, y - cy],
        [x, y - dy],
        [x + cx, y - cy],
        [x - dx, y],
        [x + dx, y],
        [x - cx, y + cy],
        [x, y + dy],
        [x + cx, y + cy],
      ];
      const missed = edges.filter(
        ([px, py]) =>
          px >= 0 && py >= 0 && px < innerWidth && py < innerHeight && !hits(control, px, py),
      );
      if (missed.length > 0) {
        const name = (control.getAttribute('aria-label') ?? control.textContent ?? '').trim();
        const by = missed
          .map(([px, py]) => document.elementFromPoint(px, py))
          .map((other) =>
            other === null ? 'nothing' : `${other.tagName.toLowerCase()}.${other.className}`,
          );
        small.push(
          `${control.tagName.toLowerCase()}.${control.className} "${name.slice(0, 30)}" ${Math.round(box.width)}x${Math.round(box.height)}, ${missed.length} of 8 edges go to ${[...new Set(by)].join(', ')} at ${missed.map(([px, py]) => `${Math.round(px - x)},${Math.round(py - y)}`).join(' ')}`,
        );
      }
    }
    return small;
  });
}

/** Fields whose text is under 16 pixels, which a phone zooms the page in on when focused. */
async function zoomingFields(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('input, select, textarea')]
      .filter(
        (field) =>
          !['checkbox', 'radio', 'range', 'hidden'].includes(field.getAttribute('type') ?? ''),
      )
      .filter((field) => field.checkVisibility() && field.closest('[inert]') === null)
      .filter((field) => Number.parseFloat(getComputedStyle(field).fontSize) < 16)
      .map(
        (field) =>
          `${field.tagName.toLowerCase()}.${field.className} ${getComputedStyle(field).fontSize}`,
      ),
  );
}

const VIEWS = [
  'board',
  'backlog',
  'sprint',
  'graph',
  'brain',
  'activity',
  'activity?at=2099-12-31',
  'idea',
  'docs',
  'docs?doc=playbook/round-money-with-roundhalfeven',
  'insights',
  'settings',
  'needs',
  'projects',
] as const;

test('the views are behind the menu, and a ticket opens and changes by touch', async ({
  page,
  board,
}) => {
  await board.open(page, 'board');
  await expect(page.getByRole('navigation', { name: 'Views' })).toBeHidden();
  await page.getByRole('button', { name: 'Views' }).tap();
  const menu = page.getByRole('dialog', { name: 'Views' });
  await expect(menu).toBeVisible();
  await menu.getByRole('link', { name: 'Backlog' }).tap();
  await expect(menu).toBeHidden();
  await expect(page.locator('#clara-main')).toHaveAccessibleName('Backlog');

  await page.getByRole('button', { name: 'Views' }).tap();
  await page.getByRole('dialog', { name: 'Views' }).getByRole('link', { name: 'Board' }).tap();
  await page.locator('[data-card-face="PAY-7"]').tap();
  const panel = page.getByRole('complementary', { name: /PAY-7/ });
  await expect(panel).toContainText('Refund webhooks update the order');
  await panel.getByRole('button', { name: /^Status: / }).tap();
  await page.getByRole('option', { name: 'In progress' }).tap();
  await expect.poll(() => ticketOnDisk(board, 'PAY-7').status).toBe('in_progress');
  await panel.getByRole('button', { name: 'Close the ticket' }).tap();
  await expect(panel).toBeHidden();
});

test('a blocker is answered on a phone', async ({ page, board }) => {
  await board.open(page, 'needs');
  const need = page.locator('li.need').filter({ hasText: 'PAY-6' });
  await need.getByRole('button', { name: 'Answer and resume work', exact: true }).tap();
  await need.getByRole('textbox', { name: 'Answer PAY-6' }).fill('No: at most the charge.');
  await need.getByRole('button', { name: 'Send and resume work', exact: true }).tap();
  await expect(toasts(page)).toContainText('Answered PAY-6');
  expect(ticketOnDisk(board, 'PAY-6').status).toBe('in_progress');
});

test('every control on every view is at least 40 by 40, no field zooms, and axe passes', async ({
  page,
  board,
}) => {
  await board.open(page);
  for (const route of VIEWS) {
    await page.evaluate((hash) => {
      location.hash = hash;
    }, `#/${route}`);
    await expect(page).toHaveURL(new RegExp(`#/${route.replace(/[?]/g, '\\?')}$`));
    await expect(page.locator('#clara-main [aria-busy="true"]')).toHaveCount(0);
    expect(await smallTargets(page), `small targets on the ${route} view`).toEqual([]);
    expect(await zoomingFields(page), `fields a phone zooms in on, on the ${route} view`).toEqual(
      [],
    );
    expect(await seriousViolations(page), `the ${route} view`).toEqual([]);
  }
  await page.evaluate(() => {
    location.hash = '#/ticket/PAY-3';
  });
  const panel = page.getByRole('complementary', { name: /PAY-3/ });
  await expect(panel).toBeVisible();
  // Measured where the panel comes to rest, not on its way in.
  await panel.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
  expect(await smallTargets(page), 'small targets on a ticket').toEqual([]);
  expect(await zoomingFields(page), 'fields a phone zooms in on, on a ticket').toEqual([]);
  expect(await seriousViolations(page), 'a ticket').toEqual([]);
});

test.describe('a plan', () => {
  // A phone's width, tall enough for the whole plan at once: while it scrolls, the Apply bar
  // stays at the bottom over a row, which the person scrolls past, not a reach too small.
  test.use({ viewport: { width: 390, height: 1400 } });

  test('its boxes, folds and options are at least 40 by 40 too', async ({ page, board }) => {
    board.plan(`# Receipts

Send a receipt for every charge.

## Email

- Email a receipt after each charge
- Resend a receipt from the dashboard

## Records

- Keep a copy of each receipt for a year
`);
    await board.open(page, 'plan');
    const plan = page.getByRole('region', { name: 'Plan' });
    await expect(plan).toContainText('Waiting for review');
    // With a fold open, so what it holds is measured as well.
    await plan.locator('.plan-more > summary').first().tap();
    expect(await smallTargets(page), 'small targets on the plan').toEqual([]);
    expect(await seriousViolations(page), 'the plan on a phone').toEqual([]);
  });
});
