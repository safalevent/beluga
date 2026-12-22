import { expect, test, type Page } from './fixtures.js';

/**
 * Joining a factory (BLG-1527) against the demo's factory scene (src/core/network-demo.ts: bob's DM
 * carries Theo's invite to build-box). Before joining, nothing of the factory shows in Settings; the
 * invite card's Join… walks through to Sign In There; Settings › Your Computers then lists build-box
 * under Factories; Leave takes all of it away again.
 */

test.use({ demoScene: 'factory' });
test.describe.configure({ mode: 'serial' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const factoriesSection = (page: Page) => sidebar(page).getByRole('group', { name: 'Factories' });
const shot = (name: string): string => `../../.beluga/scratch/factory-join/${name}.png`;

async function computersSettings(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
  await expect(page.getByText('Where new work runs').first()).toBeVisible();
}

test('the invite card joins build-box, and Leave takes it away again', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();

  // Before: no Factories section in the sidebar, and no Factories group in Settings.
  await expect(sidebar(page).getByRole('button', { name: /^bob, / })).toBeVisible({ timeout: 30_000 });
  await expect(factoriesSection(page)).toHaveCount(0);
  await page.screenshot({ path: shot('00-no-factory') });
  await computersSettings(page);
  await page.waitForTimeout(500);
  await expect(page.locator('[data-setting-group="factories"], [data-factory]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Bob's DM carries the invite: its card opens Join a Factory with the link filled in.
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('01-invite-card') });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await expect(sheet.getByLabel('The factory’s link or code')).toHaveValue(/^beluga:\/\/factory#/);
  await page.screenshot({ path: shot('02-join-sheet') });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();

  // Joined: Sign In There, with your Claude already signed in on build-box.
  await expect(sheet.getByText('You’re in build-box')).toBeVisible();
  await expect(sheet.getByText('Sign In There')).toBeVisible();
  await expect(sheet.locator('[data-account-row="mine:claude"]')).toContainText('Signed in as a•••@example.com');
  await page.screenshot({ path: shot('03-sign-in-there') });
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(card).toContainText('You’re in build-box');
  await expect(factoriesSection(page)).toBeVisible();
  await factoriesSection(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('03b-in-a-factory') });

  // Settings › Your Computers lists it under Factories.
  await computersSettings(page);
  const row = page.locator('[data-factory]');
  await expect(row).toContainText('build-box', { timeout: 15_000 });
  await expect(row).toContainText('Ubuntu 24.04 · 3 people · 4 in the queue');
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('04-settings-factories') });

  // Leave: everything of the factory is gone again.
  await row.getByRole('button', { name: 'More for build-box' }).click();
  await page.getByRole('menuitem', { name: 'Leave build-box…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave' }).click();
  await expect(page.locator('[data-factory]')).toHaveCount(0);
  // Settings' Factories group goes, and the sidebar's Factories section with it.
  await expect(factoriesSection(page)).toHaveCount(0);
  await page.screenshot({ path: shot('05-after-leave') });
});

test('a member with no computers goes from the code to a first chat on the factory, the admin’s approval coming in by itself', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await computersSettings(page);
  await page.getByRole('button', { name: 'Add a Computer…' }).click();
  // A code only a factory makes: Join a Factory opens with it (BLG-1652).
  await page.getByRole('textbox', { name: 'The code your other device shows' }).fill('BUIL-DBOX-WAIT');
  const box = page.getByRole('textbox', { name: 'The factory’s link or code' });
  await expect(box).toHaveValue('BUIL-DBOX-WAIT');
  await page.getByRole('button', { name: 'Join', exact: true }).click();

  // The factory asks an admin first: the sheet waits, and goes on by itself when they let you in.
  await expect(page.locator('[data-join-waiting]')).toContainText('Waiting for an admin of build-box');
  await page.screenshot({ path: shot('06-waiting-for-admin') });
  await expect(page.getByText('You’re in build-box')).toBeVisible({ timeout: 30_000 });

  // What you can use there, which account runs your work, your sign-ins, then a first run.
  await expect(page.getByText('What you can use there')).toBeVisible();
  await expect(page.locator('[data-join-account]')).toContainText('Work you start there runs with');
  await expect(page.getByText('Sign In There')).toBeVisible();
  await page.screenshot({ path: shot('07-what-you-can-use') });
  await page.getByRole('button', { name: 'Start Something on build-box' }).click();

  // The composer, with Runs on set to the factory.
  await expect(page.locator('main textarea:not(.xterm-helper-textarea)')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /^Runs on build-box/ }).first()).toBeVisible();
  await page.screenshot({ path: shot('08-start-on-build-box') });
});

test('an admin updates the factory from its page with a build from this Mac', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await computersSettings(page);
  await page.getByRole('button', { name: 'Add a Computer…' }).click();
  await page.getByRole('textbox', { name: 'The code your other device shows' }).fill('BUIL-DBOX-2468');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page.getByText('You’re in build-box')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  // The page's ••• (admins): Update Beluga on build-box…, with the build:pre file this Mac made.
  const row = page.locator('[data-factory]');
  await expect(row).toContainText('build-box', { timeout: 15_000 });
  await row.getByRole('button', { name: 'Settings…' }).click();
  await page.getByRole('button', { name: 'More for build-box' }).last().click();
  await page.getByRole('menuitem', { name: 'Update Beluga on build-box…' }).click();
  const sheet = page.getByRole('dialog', { name: /Update Beluga on build-box/ });
  await expect(sheet.getByText('Beluga Pre built on this Mac, 4 min ago')).toBeVisible();
  await expect(sheet.getByText('Beluga 3.16.0 is out.')).toBeVisible();
  await expect(sheet.getByRole('radio').first()).toBeChecked();
  await sheet.getByRole('radio').nth(1).check();
  await page.screenshot({ path: shot('09-update-pick') });
  await sheet.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(sheet.locator('[data-update-state="sending"]')).toBeVisible();
  await page.screenshot({ path: shot('10-update-sending') });
  await expect(sheet.locator('[data-update-state="done"]')).toContainText('Updated: Beluga', { timeout: 20_000 });
  await page.screenshot({ path: shot('11-update-done') });
});
