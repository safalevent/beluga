import { expect, test, type Page } from './fixtures.js';

/**
 * A factory's people and settings where they already are (BLG-1588), against the demo's factory
 * scene: Settings › Devices › build-box is its own pane (people, sign-ins, an admin's
 * controls; inviting, approving a request and changing a role work there); the factory is one row
 * under friends that opens a card; Work has a Queue view. No factory page opens anywhere.
 */

test.use({ demoScene: 'factory' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-settings/${name}.png`;

async function join(page: Page): Promise<void> {
  // One demo daemon per file: a later test in it is already in build-box.
  if (await sidebar(page).locator('[data-factory-head]').first().waitFor({ timeout: 5_000 }).then(() => true, () => false)) return;
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
}

async function openComputers(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
}

test('a factory’s people and settings in Settings, its card under friends, and Work › Queue, light and dark', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await join(page);

  // Settings › Devices › build-box: its own pane.
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane).toBeVisible();
  await expect(pane.locator('[data-member]')).toHaveCount(3);

  // Approve the join request; make Mia an admin; invite from the one main action.
  await pane.locator('[data-join-request]').getByRole('button', { name: 'Approve' }).click();
  await expect(pane.locator('[data-member]')).toHaveCount(4);
  await expect(pane.locator('[data-join-request]')).toHaveCount(0);
  await pane.getByRole('button', { name: 'More for Mia' }).click();
  await page.getByRole('menuitem', { name: 'Make Admin' }).click();
  await expect(pane.locator('[data-member] [data-role="admin"]')).toHaveCount(3);
  await pane.getByRole('button', { name: 'Invite People…' }).click();
  await expect(page.getByRole('dialog', { name: /^Invite People to build-box/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // The pane, and the list it was matched to.
    await openComputers(page);
    await page.screenshot({ path: shot(`01-your-computers-${scheme}`) });
    await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
    await expect(page.locator('[data-factory-settings]')).toBeVisible();
    await page.screenshot({ path: shot(`02-factory-pane-${scheme}`) });
    await page.getByRole('button', { name: 'Devices', exact: true }).last().click();
    await page.keyboard.press('Escape');

    // The factory's group's ••• under Factories (BLG-1629), and a friend's card.
    await sidebar(page).locator('[data-factory-head]').hover();
    await sidebar(page).getByRole('button', { name: 'More for build-box' }).click();
    await expect(page.getByRole('menuitem', { name: 'build-box Settings…' })).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot(`03-factory-menu-${scheme}`) });
    await page.keyboard.press('Escape');
    await sidebar(page).getByRole('button', { name: 'mia’s profile' }).first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot(`04-friend-card-${scheme}`) });
    await page.keyboard.press('Escape');

    // Work › Queue, and Work › Plans beside it.
    await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
    await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Plans' }).click();
    await page.screenshot({ path: shot(`05-work-plans-${scheme}`) });
    await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Queue' }).click();
    await expect(page.locator('[data-factory-queue] [data-queue-item]').first()).toBeVisible();
    await page.screenshot({ path: shot(`06-work-queue-${scheme}`) });
    await sidebar(page).getByRole('button', { name: /^Chats(,|$)/ }).last().click();
  }

  // Settings… from the group's ••• goes to the pane.
  await sidebar(page).locator('[data-factory-head]').hover();
  await sidebar(page).getByRole('button', { name: 'More for build-box' }).click();
  await page.getByRole('menuitem', { name: 'build-box Settings…' }).click();
  await expect(page.locator('[data-factory-settings]')).toBeVisible();
  await expect(page.locator('[data-factory-page]')).toHaveCount(0);
});
