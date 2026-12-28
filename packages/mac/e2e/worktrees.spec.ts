import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * The Worktrees page: every worktree in your projects, who made it, whether its work is done,
 * what it takes and how much of that can be cleared; tick some, then free up their space (they
 * stay) or archive them (everything of yours kept).
 */

test.describe.configure({ mode: 'serial' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const grid = (page: Page) => page.getByRole('grid', { name: 'Worktrees' });
const row = (page: Page, name: string) => grid(page).getByRole('row', { name, exact: true });
const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOTS) return;
  // Screenshots only: let animations settle so the picture is still.
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

/** A demo worktree's folder (the demo keeps its records beside its projects). */
async function folderOf(page: Page, name: string): Promise<string> {
  const title = await sidebar(page).locator('[title$="/bob-api"], [title$="/landing"]').first().getAttribute('title');
  const home = path.join(path.dirname(path.dirname(title!)), 'home');
  const records = JSON.parse(readFileSync(path.join(home, 'workspaces.json'), 'utf8')) as { workspaces: Array<{ name: string; path: string }> };
  return records.workspaces.find((w) => w.name === name)!.path;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('Keep holds one back from cleanup, and leftover folders go only after asking', async ({ page }) => {
  // A folder an old, deleted worktree left: no git in it, not changed for days.
  const lost = path.join(path.dirname(await folderOf(page, 'add-auth')), 'left-behind');
  mkdirSync(lost, { recursive: true });
  writeFileSync(path.join(lost, 'a.txt'), 'x');
  utimesSync(lost, new Date(Date.now() - 3 * 86_400_000), new Date(Date.now() - 3 * 86_400_000));
  await sidebar(page).getByRole('button', { name: 'Worktrees' }).click();
  await row(page, 'add-auth').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Keep/ }).click();
  await page.getByRole('tab', { name: /^Kept 1/ }).click();
  await expect(row(page, 'add-auth')).toBeVisible();
  const line = page.locator('[data-lost-folders]');
  await expect(line).toContainText('1 leftover folder', { timeout: 20_000 });
  await line.getByRole('button', { name: 'Remove…' }).click();
  const alert = page.getByRole('alertdialog', { name: /Remove 1 leftover folder\?/ });
  await expect(alert).toContainText('left-behind');
  await shot(page, 'worktrees-leftovers');
  await alert.getByRole('button', { name: 'Remove' }).click();
  await expect(line).toHaveCount(0, { timeout: 15_000 });
  expect(existsSync(lost)).toBe(false);
  // Back as it was, for the tests after this one.
  await row(page, 'add-auth').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Stop Keeping/ }).click();
  await expect(page.getByRole('tab', { name: /^Kept 0/ })).toBeVisible();
});

test('archiving several at once keeps everything of theirs, and they leave the list', async ({ page }) => {
  const dir = await folderOf(page, 'new-hero');
  writeFileSync(path.join(dir, 'draft.md'), 'not committed');
  await sidebar(page).getByRole('button', { name: 'Worktrees' }).click();
  await row(page, 'new-hero').getByRole('checkbox').check();
  await row(page, 'add-auth').getByRole('checkbox').check();
  await shot(page, 'worktrees-selected');
  await page.getByRole('toolbar', { name: 'Selected worktrees' }).getByRole('button', { name: 'Archive…' }).click();
  const alert = page.getByRole('alertdialog', { name: /Archive 2 worktrees\?/ });
  await expect(alert).toContainText('Everything of yours in them is kept');
  await alert.getByRole('button', { name: 'Archive 2 Worktrees' }).click();
  await expect(row(page, 'new-hero')).toHaveCount(0, { timeout: 30_000 });
  await expect(row(page, 'add-auth')).toHaveCount(0, { timeout: 30_000 });
  // It leaves the list at once; the folder goes in the background.
  await expect.poll(() => existsSync(dir), { timeout: 30_000 }).toBe(false);
  // Back from the Overview, as it was.
  await sidebar(page).getByRole('button', { name: 'Overview' }).click();
  await page.getByRole('tab', { name: /^Archived, \d+$/ }).click();
  const archived = page.getByRole('listitem', { name: /^new-hero, archived/ });
  await archived.hover();
  await archived.getByRole('button', { name: 'Restore' }).click();
  await expect.poll(() => existsSync(path.join(dir, 'draft.md')), { timeout: 20_000 }).toBe(true);
  expect(readFileSync(path.join(dir, 'draft.md'), 'utf8')).toBe('not committed');
});
