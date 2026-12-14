import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * Archive or Delete ▸ When the Deploy Succeeds (BLG-1311): while the deploy after a merge runs, the
 * branch menu's Archive and Delete each have a submenu; picking the wait checks it. A failed deploy
 * keeps the worktree and posts a deploy card in its chat, with Fix Deploy. The demo plays a deploy
 * for any merge commit (core/ci/demo.ts): one starting "ab" runs, one starting with "f" fails.
 */

const SHOTS = path.resolve(import.meta.dirname, '../../../.beluga/scratch/deploy-wait');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const toolbar = (page: Page) => page.locator('main header').first();
const deployPill = (page: Page) => toolbar(page).locator('[data-deploy-phase]');

const pr = (state: string, sha: string): object => ({ number: 7, url: 'https://github.com/bob/api/pull/7', state, title: 'Protect the payments routes', isDraft: false, reviewDecision: '', mergeable: 'UNKNOWN', autoMergeRequest: null, statusCheckRollup: [], mergedAt: new Date().toISOString(), mergeCommit: { oid: sha } });
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd }).toString();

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

const showPr = (page: Page, state: string, sha: string): Promise<void> => {
  writeFileSync(path.join(process.env.BELUGA_HOME!, 'fake-gh.json'), JSON.stringify({ prs: { 'add-auth': pr(state, sha) } }));
  return page.evaluate(async () => {
    const boot = await import('/src/lib/boot.ts');
    const c = await boot.connect(boot.capabilities(() => ({ ok: true, message: '' })));
    await c.api.workspaces.refresh();
    const w = c.store.getState().projects.flatMap((p) => p.workspaces).find((x) => x.name === 'add-auth')!;
    await c.api.workbench.refreshPrs(w.id);
  });
};

test('Archive or Delete ▸ When the Deploy Succeeds, and the card when it fails', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: 1500, height: 860 });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await onGitHub(page, 'bob-api', 'bob/api');
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  const unfold = sidebar(page).getByRole('button', { name: "Show what's in bob-api" }).first();
  if (!(await row.isVisible()) && (await unfold.isVisible())) await unfold.click();
  await row.click();
  await expect(toolbar(page)).toContainText('add-auth');

  await showPr(page, 'OPEN', 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12');
  await expect(toolbar(page).locator('[data-branch-state]')).toContainText('#7', { timeout: 20_000 });
  await showPr(page, 'MERGED', 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12');
  await expect(deployPill(page)).toHaveAttribute('data-deploy-phase', 'running', { timeout: 30_000 });

  // The branch menu: Archive Worktree ▸ Archive Now · When the Deploy Succeeds.
  await toolbar(page).locator('[data-branch-more]').click();
  const menu = page.getByRole('menu').first();
  await menu.getByRole('menuitem', { name: /Archive Worktree/ }).hover();
  const sub = page.getByRole('menuitem', { name: /When the Deploy Succeeds/ });
  await expect(sub).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, '01-archive-submenu.png'), clip: { x: 420, y: 0, width: 1080, height: 300 } });
  await menu.getByRole('menuitem', { name: /Delete Worktree/ }).hover();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, '02-delete-submenu.png'), clip: { x: 420, y: 0, width: 1080, height: 300 } });
  await menu.getByRole('menuitem', { name: /Archive Worktree/ }).hover();
  await page.getByRole('menuitem', { name: /When the Deploy Succeeds/ }).click();
  await expect(page.getByText(/is archived once the deploy passes/)).toBeVisible();

  // Waiting: the row reads Archive Worktree After Deploy, the wait is checked, and Don't Wait cancels it.
  await page.keyboard.press('Escape');
  await toolbar(page).locator('[data-branch-more]').click();
  const waiting = page.getByRole('menu').first().getByRole('menuitem', { name: /After Deploy/ });
  await expect(waiting).toBeVisible({ timeout: 10_000 });
  await waiting.hover();
  await expect(page.getByRole('menuitem', { name: /Don’t Wait/ })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, '03-waiting.png'), clip: { x: 420, y: 0, width: 1080, height: 300 } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // The deploy fails: the worktree stays, and its chat says what failed, with Fix Deploy.
  await showPr(page, 'MERGED', 'fd12cd34ef56ab12cd34ef56ab12cd34ef56ab12');
  await expect(deployPill(page)).toHaveAttribute('data-deploy-phase', 'failed', { timeout: 20_000 });
  await page.evaluate(async () => {
    const boot = await import('/src/lib/boot.ts');
    const c = await boot.connect(boot.capabilities(() => ({ ok: true, message: '' })));
    const w = c.store.getState().projects.flatMap((p) => p.workspaces).find((x) => x.name === 'add-auth')!;
    await c.api.ci.afterDeploy(w.id, 'delete');
  });
  const card = page.locator('[data-deployed="failed"]');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText('Deploy failed');
  await expect(card.getByRole('button', { name: 'Fix Deploy…' })).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SHOTS, '04-failed-card.png') });
  const box = (await card.boundingBox())!;
  await page.screenshot({ path: path.join(SHOTS, '05-failed-card-close.png'), clip: { x: Math.max(0, box.x - 80), y: Math.max(0, box.y - 30), width: Math.min(1500, box.width + 160), height: box.height + 60 } });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, '06-failed-card-dark.png'), clip: { x: Math.max(0, box.x - 80), y: Math.max(0, box.y - 30), width: Math.min(1500, box.width + 160), height: box.height + 60 } });
});
