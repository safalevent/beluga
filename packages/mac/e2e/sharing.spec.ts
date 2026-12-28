import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { personRow } from './helpers.js';

/** Inviting, people and sharing, the Mac way: sheets, cards and real controls (against the demo). */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await expect(personRow(page, 'bob')).toBeVisible({ timeout: 15_000 });
});

test("a workspace shared with you: its conversation, and a search over its files (no shell tab)", async ({ page }) => {
  // bob's workspace sits in his shared bob-api, under "bob's conversations".
  const payments = sidebar(page).getByRole('button', { name: 'payments' });
  if (!(await payments.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api, shared by bob' }).getByRole('button', { name: "Show what's in bob-api" }).click();
  await payments.click();
  await expect(page.getByText(/retries keep double-charging, can you look at the webhook handler\?/)).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Terminal' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Files' }).click();
  await page.getByLabel('Search the files').fill('TODO');
  await page.keyboard.press('Enter');
  const results = page.getByRole('list', { name: 'Search results' });
  await expect(results.getByRole('listitem').filter({ hasText: 'NOTES.md' })).toBeVisible({ timeout: 15_000 });
  await results.getByRole('listitem').filter({ hasText: 'NOTES.md' }).first().click();
  await expect(page.getByRole('region', { name: 'NOTES.md' })).toBeVisible();
});
