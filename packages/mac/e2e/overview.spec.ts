import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * The Overview shows everything, archived worktrees and chats too: segments with counts, a
 * project popup, a search (⌘F), and one-click Restore; deleting for good always asks first.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const row = (page: Page, name: string) => page.getByRole('listitem', { name: new RegExp(`^${name},`) });
/** Opening a workspace leaves the Overview for it (its header names it). */
async function expectOpened(page: Page, name: string): Promise<void> {
  await expect(page.getByRole('tablist', { name: 'Show' })).toBeHidden({ timeout: 20_000 });
  await expect(page.getByRole('main')).toContainText(name);
}
const segment = (page: Page, name: string) => page.getByRole('tab', { name: new RegExp(`^${name}, \\d+$`) });

async function overview(page: Page): Promise<void> {
  await sidebar(page).getByRole('button', { name: 'Overview' }).click();
  await expect(page.getByRole('tablist', { name: 'Show' })).toBeVisible();
}

/** Archive from the row's right-click menu (everything of yours is kept, uncommitted work too). */
async function archive(page: Page, name: string): Promise<void> {
  await segment(page, 'All').click();
  await row(page, name).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Archive/ }).click();
  const alert = page.getByRole('alertdialog', { name: new RegExp(`Archive “${name}”`) });
  await expect(alert).toContainText('Everything of yours is kept');
  await alert.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(alert).toBeHidden();
  await expect(row(page, name)).toHaveAccessibleName(`${name}, archived`, { timeout: 15_000 });
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await overview(page);
});

/** A demo worktree's folder (the demo keeps its records beside its projects; a project row's tooltip is its folder). */
async function folderOf(page: Page, name: string): Promise<string> {
  const title = await sidebar(page).locator('[title$="/bob-api"], [title$="/landing"]').first().getAttribute('title');
  const home = path.join(path.dirname(path.dirname(title!)), 'home');
  const records = JSON.parse(readFileSync(path.join(home, 'workspaces.json'), 'utf8')) as { workspaces: Array<{ name: string; path: string }> };
  return records.workspaces.find((w) => w.name === name)!.path;
}

test('an archived worktree is under Archived, and one click restores it as it was', async ({ page }) => {
  // Work in progress, a secret file git ignores, and dependencies that can be installed again.
  const dir = await folderOf(page, 'add-auth');
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n.env.local\n');
  writeFileSync(path.join(dir, 'package.json'), '{"name":"api"}');
  writeFileSync(path.join(dir, 'wip.txt'), 'half done');
  writeFileSync(path.join(dir, '.env.local'), 'TOKEN=1');
  mkdirSync(path.join(dir, 'node_modules', 'left-pad'), { recursive: true });
  writeFileSync(path.join(dir, 'node_modules', 'left-pad', 'index.js'), 'x'.repeat(200_000));
  await archive(page, 'add-auth');
  // It leaves the list at once; the folder goes in the background.
  await expect.poll(() => existsSync(dir), { timeout: 30_000 }).toBe(false);
  await segment(page, 'Archived').click();
  await expect(segment(page, 'Archived')).toHaveAttribute('aria-selected', 'true');
  const archived = row(page, 'add-auth');
  await expect(archived).toBeVisible();
  await expect(archived).toContainText('beluga/add-auth');
  // Archived smartly: it says what it freed.
  await expect(archived).toContainText(/Freed \d/);
  await expect(row(page, 'webhook-retries')).toBeHidden();

  // The segment is remembered.
  await page.reload();
  await overview(page);
  await expect(segment(page, 'Archived')).toHaveAttribute('aria-selected', 'true');

  await row(page, 'add-auth').hover();
  await row(page, 'add-auth').getByRole('button', { name: 'Restore' }).click();
  // Restoring opens it, and it's in the sidebar again.
  await expectOpened(page, 'add-auth');
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toBeVisible();
  // As it was: the work in progress and the secret file; dependencies are made again, not kept.
  expect(readFileSync(path.join(dir, 'wip.txt'), 'utf8')).toBe('half done');
  expect(readFileSync(path.join(dir, '.env.local'), 'utf8')).toBe('TOKEN=1');
  expect(existsSync(path.join(dir, 'node_modules'))).toBe(false);
  await overview(page);
  // Out of Archived (the demo keeps a plan's archived chat there, so it isn't empty).
  await expect(segment(page, 'Archived')).toHaveAttribute('aria-selected', 'true');
  await expect(row(page, 'add-auth')).toBeHidden();
  await segment(page, 'All').click();
  await expect(row(page, 'add-auth')).not.toHaveAccessibleName(/archived/);
});
