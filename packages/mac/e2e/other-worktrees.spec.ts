import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/** Worktrees made outside Beluga: plain rows after Beluga's own (name, then where), an info page instead of an empty chat, and nothing removed without asking. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** Projects start folded (what you unfold is remembered): show what's in one, if it's folded. */
async function unfold(page: Page, name: string): Promise<void> {
  // Two projects with one name are told apart by their parent folder, "name (parent)"; the newest is last.
  const toggle = page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: new RegExp(`^(Show what's in|Fold) ${name}( \\(.+\\))?$`) }).last();
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-label'))!.startsWith('Show')) await toggle.click();
}
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

/** A project with two worktrees a script made: one with a commit of its own, one with nothing new (stale). */
function makeRepo(): { repo: string; ext: string; stale: string } {
  const base = mkdtempSync(path.join(os.tmpdir(), 'beluga-e2e-others-'));
  const repo = path.join(base, 'outside-app');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(path.join(repo, 'README.md'), '# hi\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const ext = path.join(base, 'review-154');
  git(repo, 'worktree', 'add', '-q', '-b', 'pr-154', ext);
  writeFileSync(path.join(ext, 'fix.txt'), 'fix\n');
  git(ext, 'add', '.');
  git(ext, 'commit', '-q', '-m', 'Fix the catalog');
  const stale = path.join(base, 'old-spike');
  git(repo, 'worktree', 'add', '-q', '-b', 'spike', stale);
  return { repo, ext, stale };
}

async function addProject(page: Page, repo: string): Promise<void> {
  await sidebar(page).getByRole('button', { name: /Add a project/ }).first().click();
  // The + may open a small menu first (Add Projects… / New Group).
  const item = page.getByRole('menuitem', { name: /Add Projects/ });
  await item.waitFor({ state: 'visible', timeout: 2000 }).then(() => item.click(), () => undefined);
  const sheet = page.getByRole('dialog', { name: 'Add projects' });
  await sheet.getByRole('textbox', { name: 'Folder path' }).fill(repo);
  await sheet.getByRole('button', { name: 'Add', exact: true }).last().click();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toBeHidden();
  await unfold(page, path.basename(repo));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('a worktree made outside Beluga is a plain row with where it is; its page says what it is, and removing it asks first', async ({ page }) => {
  const { repo, ext, stale } = makeRepo();
  await addProject(page, repo);
  // No folds by what made them: just the worktrees, by name.
  const row = sidebar(page).getByRole('button', { name: 'review-154', exact: true });
  await expect(row).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: 'old-spike', exact: true })).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: /^(Other Worktrees|Conductor|Claude Code)\b/ })).toHaveCount(0);
  // Where it is: quietly after the name, the whole path in the tooltip.
  await expect(row).toHaveAttribute('title', /beluga-e2e-others-[^/]+\/review-154$/);
  await expect(row).toContainText(/beluga-e2e-others-|…\//);
  await row.click();

  const info = page.getByTestId('worktree-info');
  await expect(info).toBeVisible();
  await expect(info.getByText('Made outside Beluga')).toBeVisible();
  await expect(info.getByText('pr-154', { exact: true })).toBeVisible();
  await expect(info.getByText('Fix the catalog')).toBeVisible();
  await expect(info.getByText(/1 commit ahead/)).toBeVisible();
  await expect(info.getByText(/No Claude Code conversation ran in this folder/)).toBeVisible();
  await expect(info.getByRole('button', { name: 'Start a Conversation Here' })).toBeVisible();
  await expect(info).not.toContainText(/Conductor/);

  // Remove asks first; Cancel keeps everything.
  await info.getByRole('button', { name: 'Remove Worktree…' }).click();
  const alert = page.getByRole('alertdialog', { name: 'Remove “review-154”?' });
  await expect(alert).toBeVisible();
  await expect(alert.getByText(/The branch/)).toContainText('pr-154');
  await alert.getByRole('button', { name: 'Cancel' }).click();
  await expect(alert).toBeHidden();
  expect(existsSync(ext)).toBe(true);

  // Confirmed: the folder goes, the branch stays.
  await info.getByRole('button', { name: 'Remove Worktree…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect.poll(() => existsSync(ext)).toBe(false);
  expect(git(repo, 'branch', '--list', 'pr-154')).toContain('pr-154');
  await expect(sidebar(page).getByRole('button', { name: 'review-154', exact: true })).toBeHidden();

  // Clean Up Worktrees… is the project's (on its home; its menu's Manage Worktrees… opens the Worktrees page): it lists the stale one, ticked, without saying what made it, and removes it only when asked.
  await sidebar(page).getByRole('button', { name: 'outside-app', exact: true }).click();
  await page.getByRole('region', { name: 'Worktrees' }).getByRole('button', { name: 'Clean Up Worktrees…' }).click();
  const clean = page.getByRole('alertdialog', { name: 'Clean up worktrees in outside-app?' });
  await expect(clean).toBeVisible();
  await expect(clean.getByRole('checkbox', { name: /old-spike/ })).toBeChecked();
  await expect(clean.getByText(/already in/)).toBeVisible();
  await expect(clean).not.toContainText(/Conductor|Other Worktrees/);
  expect(existsSync(stale)).toBe(true);
  await clean.getByRole('button', { name: 'Remove 1' }).click();
  await expect.poll(() => existsSync(stale)).toBe(false);
  expect(git(repo, 'branch', '--list', 'spike')).toContain('spike');
  // Nothing made outside Beluga is left: the project's menu stops offering it.
  await sidebar(page).getByRole('button', { name: 'outside-app', exact: true }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /Show in Finder|Hide Project/ }).first()).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Clean Up Worktrees…' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});
