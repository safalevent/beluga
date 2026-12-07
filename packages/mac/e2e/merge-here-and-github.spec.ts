import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { pick } from './helpers.js';

/**
 * Create PR leads, and its chevron merges with no pull request (BLG-1201): into main on GitHub and on
 * this Mac at once, or on this Mac only. Then the button is whatever half is missing (Push main, or
 * Update main after a merge on GitHub), and once both have it, Merged with Archive stays.
 * The demo's projects are real git folders with a local origin, so every merge here really happens.
 */

const SHOTS = path.resolve(import.meta.dirname, '../../../.beluga/scratch/merge-ui');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const toolbar = (page: Page) => page.locator('main header').first();
const mainStep = (page: Page) => toolbar(page).locator('[data-branch-step]');
const pill = (page: Page) => toolbar(page).locator('[data-branch-state]');
const branchGroup = (page: Page) => toolbar(page).getByRole('group', { name: /^Branch:/ });
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd }).toString();
const shot = async (page: Page, name: string): Promise<void> => {
  if (!(await page.getByRole('menu').or(page.getByRole('alertdialog')).count())) await expect(toolbar(page).locator('[data-branch-step]')).toBeEnabled({ timeout: 20_000 });
  await page.screenshot({ path: path.join(SHOTS, name) });
};

/** A worktree's folder, after Beluga looks at it again (its status, then its PR). */
const lookAgain = (page: Page, name: string): Promise<string> =>
  page.evaluate(async (n) => {
    const boot = await import('/src/lib/boot.ts');
    const c = await boot.connect(boot.capabilities(() => ({ ok: true, message: '' })));
    await c.api.workspaces.refresh();
    const w = c.store.getState().projects.flatMap((p) => p.workspaces).find((x) => x.name === n)!;
    await c.api.workbench.refreshPrs(w.id);
    return w.path;
  }, name);

/** Make a demo project read as on GitHub: origin is a github.com address that git maps to its local bare repo. */
async function onGitHub(page: Page, project: string, slug: string): Promise<void> {
  const root = await page.evaluate(async (n) => {
    const boot = await import('/src/lib/boot.ts');
    const c = await boot.connect(boot.capabilities(() => ({ ok: true, message: '' })));
    return c.store.getState().projects.find((p) => p.name === n)!.root;
  }, project);
  const bare = git(root, 'remote', 'get-url', 'origin').trim();
  const url = `https://github.com/${slug}.git`;
  git(root, 'config', `url.${bare}.insteadOf`, url);
  git(root, 'remote', 'set-url', 'origin', url);
}

async function open(page: Page, project: string, name: string): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  const unfold = sidebar(page).getByRole('button', { name: `Show what's in ${project}` }).first();
  if (!(await row.isVisible()) && (await unfold.isVisible())) await unfold.click();
  await row.click();
  await expect(toolbar(page)).toContainText(name);
}

test('merge into main here and on GitHub, or here only, then the missing half leads', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: 1680, height: 900 });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await page.keyboard.press('Meta+,');
  await page.getByRole('button', { name: 'Appearance' }).click();
  await pick(page, 'Appearance', 'Dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await onGitHub(page, 'bob-api', 'bob/api');
  await onGitHub(page, 'landing', 'you/landing');

  // 1. Committed work, no PR: Create PR leads; its chevron has both merges.
  await open(page, 'bob-api', 'webhook-retries');
  const hooks = await lookAgain(page, 'webhook-retries');
  git(hooks, 'add', 'src/webhooks.ts');
  git(hooks, 'commit', '-qm', 'Retry webhooks with backoff');
  await lookAgain(page, 'webhook-retries');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'pr', { timeout: 20_000 });
  await toolbar(page).getByRole('button', { name: 'Other steps for this branch' }).click();
  await expect(page.getByRole('menuitem', { name: /^Merge into main…/ })).toBeVisible();
  const hereOnly = page.getByRole('menuitem', { name: /^Merge into main on This Mac Only…/ });
  await expect(hereOnly).toBeVisible();
  await hereOnly.hover();
  await shot(page, '01-create-pr-menu.png');

  // 2. On this Mac only: the merge sheet, then Merged on this Mac with Push main leading.
  await hereOnly.click();
  const panel = page.getByRole('dialog', { name: /^Merge/ });
  await expect(panel).toBeVisible();
  await panel.locator('[data-merge-confirm]').click();
  await lookAgain(page, 'webhook-retries');
  await expect(pill(page)).toHaveAttribute('data-branch-state', 'merged', { timeout: 20_000 });
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'push_main');
  await expect(branchGroup(page)).toHaveAttribute('aria-label', 'Branch: Merged on this Mac');
  await shot(page, '02-merged-here-push-main.png');

  // 3. Pushed: in both places, so Merged and Archive stay.
  await mainStep(page).click();
  await lookAgain(page, 'webhook-retries');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'archive', { timeout: 20_000 });
  await expect(branchGroup(page)).toHaveAttribute('aria-label', 'Branch: Merged');
  await shot(page, '03-merged-both-archive.png');

  // 4. Here and on GitHub in one go: it says what it does first.
  await open(page, 'bob-api', 'add-auth');
  await lookAgain(page, 'add-auth');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'pr', { timeout: 20_000 });
  await toolbar(page).getByRole('button', { name: 'Other steps for this branch' }).click();
  await page.getByRole('menuitem', { name: /^Merge into main…/ }).click();
  const confirm = page.getByRole('alertdialog', { name: /^Merge .*add-auth into main\?/ });
  await expect(confirm).toBeVisible();
  await shot(page, '04-merge-everywhere-confirm.png');
  await confirm.getByRole('button', { name: 'Merge into main' }).click();
  await expect(page.getByText(/Merged .*add-auth into main on GitHub and on this Mac/).first()).toBeVisible({ timeout: 20_000 });
  await lookAgain(page, 'add-auth');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'archive', { timeout: 20_000 });
  await shot(page, '05-merged-everywhere.png');

  // 5. Its PR merged on GitHub, main here is behind: Update main on This Mac leads.
  await open(page, 'landing', 'new-hero');
  const hero = await lookAgain(page, 'new-hero');
  git(hero, 'add', '-A', 'content');
  git(hero, 'commit', '-qm', 'New hero line');
  git(hero, 'fetch', '-q', 'origin');
  git(hero, 'merge', '-q', '--no-edit', 'origin/main');
  git(hero, 'push', '-q', 'origin', 'HEAD:main');
  git(hero, 'stash', '-u', '-q');
  writeFileSync(path.join(process.env.BELUGA_HOME!, 'fake-gh.json'), JSON.stringify({ prs: { 'new-hero': { number: 12, url: 'https://github.com/you/landing/pull/12', state: 'MERGED', title: 'New hero line', isDraft: false, reviewDecision: '', mergeable: 'MERGEABLE', autoMergeRequest: null, statusCheckRollup: [] } } }));
  await lookAgain(page, 'new-hero');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'update_main', { timeout: 20_000 });
  await expect(branchGroup(page)).toHaveAttribute('aria-label', 'Branch: Merged on GitHub');
  await shot(page, '06-merged-github-update-main.png');
  await mainStep(page).click();
  await lookAgain(page, 'new-hero');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'archive', { timeout: 20_000 });
  await shot(page, '07-updated-archive.png');
});
