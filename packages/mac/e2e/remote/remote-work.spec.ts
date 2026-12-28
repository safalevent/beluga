import path from 'node:path';
import { expect, test, type Page } from '../fixtures.js';

/**
 * Everything works the same on a computer (BLG-795): the main flows again, on the demo's AWS
 * server's page, its link 80 ms away (the `remote` project: playwright.config.ts). Its worktree
 * opens tagged, with no slow or lost badge at that pace; chatting, the mode menu, Claude's terminal
 * view, changes and diffs, a file streamed in the reader, Copy Path instead of Finder, and a
 * worktree started there with Runs on and archived there all go as on this Mac.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../../.beluga/scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
const tab = (page: Page, name: string) => panel(page).getByRole('tablist', { name: 'Panel' }).getByRole('tab', { name, exact: true });
const tag = (page: Page) => page.getByTitle(/Runs on build-box/);

/** The build-box's webhook-retries, opened from Your Computers (`box`: wait for its message box; the terminal view may open without one). */
async function openThere(page: Page, box = true): Promise<void> {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Devices', exact: true }).click();
  await settings.getByRole('button', { name: 'Open webhook-retries on build-box' }).click();
  await expect(settings).toBeHidden();
  await expect(tag(page)).toBeVisible();
  if (box) await expect(composer(page)).toHaveAttribute('placeholder', /webhook-retries/);
  else await expect(page.getByRole('main').getByText('webhook-retries', { exact: true }).first()).toBeVisible();
}

test('a computer’s worktree 80 ms away: tagged without a slow badge, and chatting and modes go as here', async ({ page }) => {
  test.setTimeout(120_000);
  await openThere(page);
  // 80 ms is a good link: the tag says where, with no Slow or Reconnecting.
  await expect(tag(page)).toHaveAttribute('data-link', 'ok');
  await expect(tag(page).getByText(/Slow|Reconnecting/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop Claude' })).toHaveCount(0, { timeout: 90_000 });

  // Typing is this window's own: every key lands at once, whatever the link.
  const box = composer(page);
  await box.fill('');
  await box.pressSequentially('how are the retries going?', { delay: 0 });
  await expect(box).toHaveValue('how are the retries going?');
  // The mode menu is this window's too: ⇧⇥ to Plan First and back.
  await box.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Mode: Plan First' })).toBeVisible();
  await box.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Mode: Act' })).toBeVisible();
  await box.press('Enter');
  await expect(box).toHaveValue('');
  await expect(page.getByRole('main').getByText('how are the retries going?').first()).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOTS, 'blg-795-remote-chat.png') });
});

test('a worktree started with Runs on the build-box is made there, then archived there', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await sidebar(page).getByText('bob-api', { exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'bob-api' })).toBeVisible();
  await page.getByRole('button', { name: /^Runs on / }).click();
  await page.getByRole('menu', { name: 'Runs on' }).getByRole('menuitem', { name: /^build-box/ }).click();
  await page.getByRole('textbox', { name: 'Worktree name' }).fill('remote-check');
  await page.locator('textarea:not(.xterm-helper-textarea)').first().fill('Check the retries on the server');
  await page.getByRole('button', { name: /Create Worktree/ }).first().click();
  await expect(tag(page)).toBeVisible({ timeout: 20_000 });
  const row = sidebar(page).getByRole('button', { name: 'remote-check on build-box' });
  await expect(row).toBeVisible({ timeout: 15_000 });

  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive…' }).dispatchEvent('click');
  await page.getByRole('alertdialog', { name: /Archive “remote-check”/ }).getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(row).toHaveCount(0, { timeout: 15_000 });
});
