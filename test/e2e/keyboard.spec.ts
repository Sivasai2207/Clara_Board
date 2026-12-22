/**
 * The whole of a morning's work with the keyboard alone: no click, no pointer. Every step is
 * a key a person presses, and every check is where the focus went and what reached disk.
 */
import type { Page } from '@playwright/test';
import { card, expect, test, ticketOnDisk, toasts } from './clara.js';

/** Presses Tab until the focus is on a control with this name, as a person would. */
async function tabTo(page: Page, name: string | RegExp, most = 60): Promise<void> {
  for (let presses = 0; presses < most; presses++) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      return element === null
        ? ''
        : (element.getAttribute('aria-label') ?? element.textContent ?? '').trim();
    });
    if (typeof name === 'string' ? focused === name : name.test(focused)) return;
  }
  throw new Error(`Tab never reached ${String(name)} in ${most} presses.`);
}

test('a morning on the board by keyboard alone', async ({ page, board }) => {
  await board.open(page, 'board');

  // j puts the keyboard on the board; arrows walk it; Enter opens; Escape comes back.
  await page.keyboard.press('j');
  await expect(card(page, 'PAY-10')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(card(page, 'PAY-1')).toBeFocused();
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await expect(card(page, 'PAY-7')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/ticket\/PAY-7$/);
  await expect(page.getByRole('complementary', { name: /PAY-7/ })).toContainText(
    'Refund webhooks update the order',
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary', { name: /PAY-7/ })).toBeHidden();
  await expect(card(page, 'PAY-7')).toBeFocused();

  // c adds a ticket; Enter in the title sends the form.
  await page.keyboard.press('c');
  await expect(page.getByRole('dialog', { name: 'New ticket' })).toBeVisible();
  await page.keyboard.type('Email the receipt as a PDF');
  await page.keyboard.press('Enter');
  await expect(toasts(page)).toContainText('Added PAY-13.');
  expect(ticketOnDisk(board, 'PAY-13').title).toBe('Email the receipt as a PDF');

  // n goes to what needs you; the answer is typed and sent with the keyboard.
  await page.keyboard.press('Escape');
  await page.keyboard.press('n');
  await expect(page.locator('#clara-main')).toHaveAccessibleName(/needs you/i);
  // The page is named before its list has loaded; a person waits for it before tabbing.
  await expect(
    page.locator('#clara-main').getByText('Answer and resume work', { exact: true }),
  ).toBeVisible();
  await tabTo(page, 'Answer and resume work');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Answer PAY-6' })).toBeFocused();
  await page.keyboard.type('Yes, up to the charge plus shipping.');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(toasts(page)).toContainText('Answered PAY-6');
  expect(ticketOnDisk(board, 'PAY-6').status).toBe('in_progress');

  // g then a letter goes to a view; ? lists every shortcut, and Escape closes the list.
  await page.keyboard.press('g');
  await page.keyboard.press('s');
  await expect(page.locator('#clara-main')).toHaveAccessibleName('Sprint');
  await page.keyboard.press('Shift+?');
  const shortcuts = page.getByRole('dialog', { name: /shortcuts/i });
  await expect(shortcuts).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(shortcuts).toBeHidden();
  await page.keyboard.press('g');
  await page.keyboard.press('b');
  await expect(page.locator('#clara-main')).toHaveAccessibleName('Board');
});

test('the focus is always visible', async ({ page, board }) => {
  await board.open(page, 'board');
  for (let presses = 0; presses < 25; presses++) {
    await page.keyboard.press('Tab');
    const outline = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return 'body';
      const style = getComputedStyle(element);
      const ring = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0;
      const shadow = style.boxShadow !== 'none';
      return ring || shadow ? 'ok' : `${element.tagName} ${element.className}`;
    });
    expect(outline, 'every focused control shows a ring').toMatch(/^(ok|body)$/);
  }
});

// Regression: the comment box said `⌘ Enter` sends on every system, where most have no `⌘`.
for (const [system, agent, key] of [
  [
    'Linux',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
    'Ctrl',
  ],
  ['a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/131.0', '⌘'],
] as const) {
  test.describe(`on ${system}`, () => {
    test.use({ userAgent: agent });
    test(`the comment box names the key ${system} has for sending`, async ({ page, board }) => {
      await board.open(page, 'ticket/PAY-4');
      await expect(page.locator('.comment-hint')).toHaveText(`${key} Enter sends`);
    });
  });
}
