import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * Git on the project home and in History, on the demo's landing project (several people, merged
 * branches, a tag, and 3 commits on origin/main you haven't pulled): Update main (a fast-forward,
 * and changes in the way set aside and put back). The tests run in order.
 */

test.describe.configure({ mode: 'serial' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=e2e@beluga.dev', '-c', 'user.name=E2E Teammate', ...args], { cwd, stdio: 'pipe' }).toString();
const LINES = Array.from({ length: 12 }, (_, i) => `note ${i + 1}`);
const notes = (edits: Record<number, string> = {}) => `${LINES.map((l, i) => edits[i] ?? l).join('\n')}\n`;

async function openLanding(page: Page): Promise<string> {
  const row = sidebar(page).locator('[title$="/landing"]').first();
  await expect(row).toBeVisible();
  const root = (await row.getAttribute('title'))!;
  await sidebar(page).getByText('landing', { exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'landing' })).toBeVisible();
  return root;
}

/** A teammate's clone of landing's origin that pushes a commit. */
function teammatePushes(root: string, file: string, content: string, message: string): void {
  const origin = git(root, 'remote', 'get-url', 'origin').trim();
  const clone = mkdtempSync(path.join(os.tmpdir(), 'beluga-e2e-mate-'));
  git(clone, 'clone', '-q', origin, '.');
  writeFileSync(path.join(clone, file), content);
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', message);
  git(clone, 'push', '-q', 'origin', 'main');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('Update main fast-forwards a clean main', async ({ page }) => {
  await openLanding(page);
  await page.getByRole('button', { name: 'Update main' }).click();
  await expect(page.getByText('Up to date with origin/main')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Update main' })).toHaveCount(0);
});

test('changes in the way: stash, update, and put them back', async ({ page }) => {
  const root = await openLanding(page);
  teammatePushes(root, 'notes.txt', notes(), 'Add notes');
  await page.getByRole('button', { name: 'Fetch' }).click();
  await expect(page.getByText('1 behind origin/main')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Update main' }).click();
  await expect(page.getByText('Up to date with origin/main')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => git(root, 'rev-parse', 'HEAD'), { timeout: 15_000 }).toBe(git(root, 'rev-parse', 'origin/main'));
  // Now a teammate edits the top of the file while you edit its end, uncommitted.
  teammatePushes(root, 'notes.txt', notes({ 0: 'from the teammate' }), 'Edit the notes');
  writeFileSync(path.join(root, 'notes.txt'), notes({ 11: 'mine, not committed' }));
  await page.getByRole('button', { name: 'Fetch' }).click();
  await expect(page.getByText('1 behind origin/main')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Update main' }).click();
  const alert = page.getByRole('alertdialog', { name: 'Your uncommitted changes are in the way' });
  await expect(alert).toBeVisible({ timeout: 15_000 });
  await expect(alert.getByText('notes.txt')).toBeVisible();
  await expect(alert.getByRole('button', { name: 'Move to Worktree' })).toBeVisible();
  await alert.getByRole('button', { name: 'Stash and Update' }).click();
  await expect(alert).toHaveCount(0);
  await expect.poll(() => git(root, 'stash', 'list').trim(), { timeout: 15_000 }).toBe('');
  await expect.poll(() => readFileSync(path.join(root, 'notes.txt'), 'utf8'), { timeout: 15_000 }).toBe(notes({ 0: 'from the teammate', 11: 'mine, not committed' }));
  expect(readFileSync(path.join(root, 'notes.txt'), 'utf8')).toBe(notes({ 0: 'from the teammate', 11: 'mine, not committed' }));
  expect(git(root, 'stash', 'list').trim()).toBe('');
  // Leave the demo's main folder clean for the other tests.
  git(root, 'checkout', '--', 'notes.txt');
});
