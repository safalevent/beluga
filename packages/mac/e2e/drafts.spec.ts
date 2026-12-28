import { expect, test, type Page } from './fixtures.js';
import { newWorktreeNoChat } from './helpers.js';

/**
 * Unsent words stay with their own chat (BLG-24): a new worktree page keeps its task, its branch,
 * its name and its pasted images while you're elsewhere, and no other chat's box ever shows them.
 * Every chat keeps its own the same way; sending (or creating the worktree) clears it.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();

async function newWorktree(page: Page, project: string): Promise<void> {
  await sidebar(page).getByRole('button', { name: project }).first().hover();
  await newWorktreeNoChat(page, project);
  await expect(page.getByRole('group', { name: 'New worktree' })).toBeVisible();
}

async function openWorkspace(page: Page, name: string): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name, exact: true }).click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name));
}

const groupChat = async (page: Page): Promise<void> => {
  await sidebar(page).getByRole('button', { name: 'Group chat' }).click();
  await expect(composer(page)).toHaveAttribute('placeholder', /Message/);
};

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('every chat keeps its own unsent words; sending or creating the worktree clears them', async ({ page }) => {
  await groupChat(page);
  await composer(page).fill('for the room, later');
  await openWorkspace(page, 'webhook-retries');
  await expect(composer(page)).toHaveValue('');
  await composer(page).fill('remember the word mango');
  await groupChat(page);
  await expect(composer(page)).toHaveValue('for the room, later');
  await openWorkspace(page, 'webhook-retries');
  await expect(composer(page)).toHaveValue('remember the word mango');
  // Sent: gone from the box, here and when you come back.
  await composer(page).press('Enter');
  await expect(page.getByText('remember the word mango').last()).toBeVisible();
  await expect(composer(page)).toHaveValue('');
  await groupChat(page);
  await openWorkspace(page, 'webhook-retries');
  await expect(composer(page)).toHaveValue('');

  // A new worktree made from its page: the page starts empty again.
  await newWorktree(page, 'bob-api');
  await page.getByLabel('Worktree name').fill('e2e-drafts');
  await composer(page).fill('say hello');
  await page.getByRole('button', { name: /Create Worktree/ }).click();
  await expect(sidebar(page).getByRole('button', { name: 'e2e-drafts', exact: true })).toBeVisible({ timeout: 20_000 });
  await newWorktree(page, 'bob-api');
  await expect(composer(page)).toHaveValue('');
  await expect(page.getByLabel('Worktree name')).toHaveValue('');
});
