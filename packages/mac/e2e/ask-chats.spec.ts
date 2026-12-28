import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

/**
 * BLG-63: the sidebar search's last row asks about the query in a new Ask chat of Your Mac. Its agent
 * only reads chats, and answers with the chips of the chats it used: on demo data, the "Webhook tests
 * fail on CI" and "CI keeps going red" chats, where flaky tests were fixed. A follow-up works there too.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const field = (page: Page) => sidebar(page).getByRole('textbox', { name: 'Search chats and messages' });
const results = (page: Page) => sidebar(page).getByRole('listbox', { name: 'Search results' });
const box = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
/** SHOTS=<folder>: save screenshots there. */
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test('the sidebar search’s last row asks about the query, and the answer cites the right chats with chips', async ({ page }) => {
  await page.goto('/');
  await field(page).fill('how did we fix the flaky tests?');
  const ask = results(page).getByRole('option').last();
  await expect(ask).toContainText('Ask about “how did we fix the flaky tests?”');
  await shot(page, '01-ask-row');
  await ask.click();

  // A new chat of Your Mac, open now, titled by the question.
  const tab = page.getByRole('tablist', { name: /^Your (Mac|Windows|Linux)’s chats$/ }).getByRole('tab', { selected: true });
  await expect(tab).toContainText('how did we fix');
  const answer = page.locator('main [data-md]').filter({ hasText: 'about it' }).last();
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(answer.getByRole('button', { name: /Webhook tests fail on CI/ })).toBeVisible();
  await expect(answer.getByRole('button', { name: /CI keeps going red/ })).toBeVisible();
  await expect(answer).toContainText('fake timers');
  await shot(page, '02-answer');

  // A follow-up in the same chat.
  await box(page).fill('and the e2e one?');
  await box(page).press('Enter');
  await expect(page.locator('main [data-md]').filter({ hasText: 'about it' })).toHaveCount(2, { timeout: 30_000 });
  await shot(page, '03-follow-up');
});
