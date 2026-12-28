import { expect, test, type Page } from './fixtures.js';

/**
 * The workspace screen: the conversation stays in the center, and the right panel has the
 * Scratch, Changes, Files and Info tabs, and Terminal below (⌥⌘0 hides it, ⌥⌘1…5 pick a tab). ⌘J's terminal can
 * also be a drawer under the chat. A diff or a file can take the center for a while (Esc goes back).
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const tab = (page: Page, name: string) => panel(page).getByRole('tab', { name, exact: true });

async function openWorkspace(page: Page, name = 'add-auth'): Promise<void> {
  // The projects are in (right after a reload they arrive a moment later).
  await expect(sidebar(page).getByRole('button', { name: 'bob-api' }).first()).toBeVisible();
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name, exact: true }).click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('Changes: a file’s diff right in the panel, closed with Esc, and in full with ⌘↩', async ({ page }) => {
  await openWorkspace(page);
  await tab(page, 'Changes').click();
  await expect(panel(page).getByText(/2 files changed/)).toBeVisible();
  await panel(page).getByRole('option', { name: /server\.ts/ }).click();
  const diff = panel(page).getByRole('region', { name: 'Changes in server.ts' });
  await expect(diff).toBeVisible();
  await expect(diff.locator('tr').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(diff).toBeHidden();
  // Arrow keys move through the files; ⌘↩ opens the one picked in full.
  await panel(page).getByRole('listbox', { name: 'Changed files' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(panel(page).getByRole('region', { name: 'Changes in auth.ts' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByRole('button', { name: 'Back to Chat' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('listbox', { name: 'Files' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Back to Chat' })).toBeHidden();
  await expect(composer(page)).toBeVisible();
});
