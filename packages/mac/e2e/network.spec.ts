import { expect, test, type Page } from './fixtures.js';

/**
 * Friends, groups and your status (the Beluga network) against the demo: turned on from the
 * sidebar's card (it starts live, no restart), bob and mia as friends who answer.
 */

test.describe.configure({ mode: 'serial' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const friend = (page: Page, name: string) => sidebar(page).getByRole('button', { name: new RegExp(`^${name}, `) });
const group = (page: Page, name: string) => sidebar(page).getByRole('button', { name: new RegExp(`^Channel ${name}\\b`) });
const toolbar = (page: Page) => page.locator('header').first();

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('the Friends card turns the network on, and friends show with their status', async ({ page }) => {
  // The run's demo starts with the network on (its friends are on it): off first, from Settings.
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'People & access' }).click();
  const on = page.getByRole('switch', { name: 'Talk with friends directly' });
  if ((await on.getAttribute('aria-checked')) === 'true') await on.click();
  await expect(on).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  const card = sidebar(page).getByRole('group', { name: 'Talk with friends' });
  await expect(card).toContainText('No server');
  await card.getByRole('button', { name: 'Turn On' }).click();
  await expect(friend(page, 'bob')).toBeVisible({ timeout: 30_000 });
  await expect(friend(page, 'bob')).toHaveAccessibleName(/^bob, Online/);
  await expect(friend(page, 'mia')).toHaveAccessibleName(/^mia, Away · 📅 in a meeting/, { timeout: 15_000 });
  await expect(group(page, 'launch')).toBeVisible();
  // Your own status at the bottom of the sidebar.
  await expect(page.getByRole('button', { name: /^Your status: Online/ })).toBeVisible();
});

test('a direct message goes to bob, and his answer comes back', async ({ page }) => {
  await friend(page, 'bob').click();
  await expect(toolbar(page)).toContainText('bob');
  await expect(page.getByRole('log', { name: 'Conversation with bob' })).toContainText('Could you look at the deploy script later?');
  const box = page.getByRole('textbox', { name: 'Message bob' });
  await box.fill('Sure, after lunch');
  await box.press('Enter');
  await expect(box).toHaveValue('');
  const log = page.getByRole('log', { name: 'Conversation with bob' });
  await expect(log).toContainText('Sure, after lunch');
  await expect(log).toContainText('On it: “Sure, after lunch”', { timeout: 15_000 });
  // Reading it here: no unread badge on his row.
  await expect(friend(page, 'bob')).not.toHaveAccessibleName(/unread/);
});
