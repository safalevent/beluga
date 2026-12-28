import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { openWork } from './helpers.js';

/**
 * The plan's chat (KLD-64): every message sent there reaches its Claude, right after the page
 * opens and while Claude is busy (queued with ⌥↩, then run; Return sends it now); Stop ends its
 * turn (BLG-10); images go with them as in any chat; and the narrow column never scrolls
 * sideways, whatever the conversation holds.
 */

const main = (page: Page) => page.locator('main');
const chat = (page: Page) => page.getByRole('complementary', { name: 'Conversation' });
const box = (page: Page) => chat(page).getByRole('textbox', { name: 'Message your agent about the plan' });

const SCRATCH = path.join(import.meta.dirname, '../../../.beluga/scratch');

test.describe.configure({ mode: 'serial' });

/** A new plan of its own (so the demo's plan stays as other specs expect it), its page open. */
async function newPlan(page: Page, goal: string): Promise<void> {
  await page.goto('/');
  await openWork(page, 'Plans');
  if (!(await page.getByRole('button', { name: 'Project: bob-api' }).isVisible())) {
    await page.getByRole('button', { name: /^Project: / }).click();
    await page.getByRole('menuitem', { name: /bob-api/ }).click();
  }
  await page.getByRole('button', { name: 'New Plan', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: /^Plan in / });
  await sheet.getByLabel('Goal').fill(goal);
  await sheet.getByRole('button', { name: 'Plan with Your Agent' }).click();
  await expect(box(page)).toBeVisible({ timeout: 20_000 });
}

test('messages sent right after the page opens and while Claude is busy all reach it', async ({ page }) => {
  await newPlan(page, 'Nightly export of invoices to the data warehouse');
  // At once, while Claude is still writing the first draft: queued (⌥↩), it waits its turn, then runs.
  await box(page).fill('add a retry budget');
  await box(page).press('Alt+Enter');
  await expect(box(page)).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Approve Plan' }).first()).toBeVisible({ timeout: 30_000 });
  await expect(chat(page)).toContainText('Added add a retry budget', { timeout: 30_000 });
  // Two in a row: the second is sent while Claude works on the first, queued (⌥↩) behind it.
  await box(page).fill('add an audit log');
  await box(page).press('Enter');
  await box(page).fill('add a dry run mode');
  await box(page).press('Alt+Enter');
  // Each was said in the chat, and each reached Claude (it changed the plan for each).
  for (const asked of ['add a retry budget', 'add an audit log', 'add a dry run mode']) {
    await expect(chat(page)).toContainText(`Added ${asked}`, { timeout: 30_000 });
  }
  await expect(chat(page).getByRole('alert')).toHaveCount(0);
  await page.screenshot({ path: path.join(SCRATCH, '10-plan-chat-delivered.png') });
});
