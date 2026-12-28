import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { machineTag, newWorktreeNoChat } from './helpers.js';

/**
 * Settings › Devices (BLG-780), on the demo's two computers (BLG-779): where new work runs,
 * one main action to add a computer, and each computer with its icon, name, kind, status, load and
 * health, with the fix for what isn't ready.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');
const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' });

/**
 * Set Up from here (BLG-1408): the build-box has no gh, so its row has one Set Up instead of a
 * command to copy. Each step shows as it goes, and gh's code shows here with its page to open.
 */
test('Set Up installs and signs a computer in from this Mac, each step shown', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  const pane = settings(page);
  await pane.getByRole('button', { name: 'Devices', exact: true }).click();
  const aws = pane.locator('[data-machine="de30a1c0ffee0002"]');
  await expect(aws.getByTestId('setup-needed')).toHaveText('gh isn’t ready on build-box');
  await expect(aws.getByText('gh auth login')).toHaveCount(0);
  await aws.screenshot({ path: path.join(SHOTS, 'blg-1408-set-up-row.png') });
  await aws.getByRole('button', { name: 'Set Up' }).click();

  const steps = aws.getByRole('region', { name: 'Setting up build-box' });
  await expect(steps.getByText('Install gh', { exact: true })).toBeVisible();
  // gh's code and its page, to open on this Mac; the computer finishes by itself.
  await expect(steps.getByRole('button', { name: /8FF6-8DD1/ })).toBeVisible({ timeout: 10_000 });
  await expect(steps.getByRole('button', { name: 'Open GitHub' })).toBeVisible();
  await aws.screenshot({ path: path.join(SHOTS, 'blg-1408-set-up-gh-code.png') });
  await expect(steps).toHaveCount(0, { timeout: 20_000 });
});

/**
 * Start the work on that computer (BLG-788): with Runs on set to the build-box, Create Worktree on
 * bob-api's New Worktree page makes the worktree there, in the same project, and opens it at once in the pane,
 * tagged with the computer, listed under bob-api with its tag.
 */
test('a worktree started with Runs on a computer is made there and opens tagged', async ({ page }) => {
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await page.goto('/');
  await expect(sidebar).toBeVisible();
  await newWorktreeNoChat(page, 'bob-api');
  await page.getByRole('button', { name: /^Runs on / }).click();
  await page.getByRole('menu', { name: 'Runs on' }).getByRole('menuitem', { name: /^build-box/ }).click();
  await expect(page.getByRole('button', { name: 'Runs on build-box' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Worktree name' }).fill('health-check');
  await page.locator('textarea:not(.xterm-helper-textarea)').first().fill('Add a health check endpoint');
  await page.getByRole('button', { name: /Create Worktree/ }).first().click();
  // Opened at once in the pane, with the computer's tag.
  await expect(machineTag(page, 'build-box')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('main').getByText('health-check').first()).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'health-check on build-box' })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOTS, 'blg-788-started-there.png') });
});
