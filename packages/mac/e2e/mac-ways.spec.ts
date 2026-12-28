import { expect, test, type Page } from './fixtures.js';
import { expectPicked, newWorktreeNoChat } from './helpers.js';

/** The Mac ways in: Stop, the toolbar's main action, right-click menus, the new worktree form, Find. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const toolbar = (page: Page) => page.locator('main header').first();

async function openWorkspace(page: Page, name: string): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name, exact: true }).click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('■ Stop stops Claude here, and what was queued comes back to the box', async ({ page }) => {
  await openWorkspace(page, 'webhook-retries');
  await composer(page).fill('Take a deep dive into the codebase');
  await composer(page).press('Enter');
  await expect(page.getByText('Take a deep dive into the codebase').last()).toBeVisible();
  const stop = page.getByRole('button', { name: 'Stop Claude' });
  await expect(stop).toBeVisible();
  await composer(page).fill('and then summarise it');
  await composer(page).press('Enter');
  await expect(page.getByRole('region', { name: 'Queued messages' })).toBeVisible();
  await stop.click();
  await expect(page.getByText('Stopped by you').last()).toBeVisible();
  await expect(stop).toBeHidden();
  await expect(composer(page)).toHaveValue('and then summarise it');
  await expect(page.getByRole('region', { name: 'Queued messages' })).toBeHidden();

  // ⌘. does the same from the keyboard.
  await composer(page).fill('Take a deep dive into the codebase');
  await composer(page).press('Enter');
  await expect(stop).toBeVisible();
  await page.keyboard.press('ControlOrMeta+.');
  await expect(stop).toBeHidden();
  await expect(page.getByText('Stopped by you')).toHaveCount(2);
});

test('a new worktree: pick the branch, name it, Create Worktree; then one click starts Claude', async ({ page }) => {
  const project = sidebar(page).getByRole('button', { name: 'bob-api' }).first();
  await project.hover();
  await newWorktreeNoChat(page, 'bob-api');
  await expect(toolbar(page)).toContainText('New Worktree');
  await expect(toolbar(page)).toContainText('bob-api');
  const base = page.getByRole('combobox', { name: 'Based on' });
  await expectPicked(base, /origin\/main|main/);
  await page.getByLabel('Worktree name').fill('e2e-polish');
  await page.getByRole('button', { name: /Create Worktree/ }).click();
  await expect(sidebar(page).getByRole('button', { name: 'e2e-polish', exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(toolbar(page)).toContainText('e2e-polish');
  // An empty conversation offers a first task.
  await page.getByRole('button', { name: 'Explain This Project' }).click();
  await expect(page.getByText(/Explain how this project is organized/)).toBeVisible();
  await expect(page.locator('[data-turn="done"]').last()).toBeVisible({ timeout: 20_000 });
});
