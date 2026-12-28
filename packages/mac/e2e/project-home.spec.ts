import { expect, test, type Page } from './fixtures.js';
import { showChats } from './helpers.js';

/**
 * Never change main: clicking a project opens its home, where a new chat starts, and a chat in
 * the main folder reads only (asking for a change there moves it into a worktree of its own).
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const home = (page: Page) => page.getByRole('main');

async function openHome(page: Page, project = 'bob-api'): Promise<void> {
  // The label itself (the row also holds the earnings pill and hover buttons), in the sidebar's Chats.
  await showChats(page);
  // The project's own row (a chat that works in it wears its name as a chip too).
  await sidebar(page).getByRole('button', { name: project, exact: true }).and(page.locator('[aria-expanded]')).first().click();
  await expect(page.getByRole('heading', { level: 1, name: project })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('asking for a change in a chat gives it a new worktree, with no card', async ({ page }) => {
  await openHome(page);
  await page.getByLabel('Question about bob-api').fill('Fix the typo in the README');
  await page.getByLabel('Question about bob-api').press('Enter');
  await expect(home(page).getByText(/Working in bob-api · branch /)).toBeVisible({ timeout: 20_000 });
  await expect(sidebar(page).getByRole('button', { name: /fix-typo-readme/ }).first()).toBeVisible();
});
