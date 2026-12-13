import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * After a worktree's pull request merges (BLG-1268), the pill beside its name shows the deploy on
 * the merge commit: Deploying with the job that matters, done/total jobs and a ring; Deployed once
 * over; Deploy failed with Investigate Deploy as the main button. The demo plays a deploy for any
 * merge commit (core/ci/demo.ts): one whose second character is "d" is over already, and one
 * starting with "f" fails. GitHub is the demo's stand-in (e2e/fake-gh.mjs); add-auth's PR is #7.
 */

const SHOTS = path.resolve(import.meta.dirname, '../../../.beluga/scratch/deploy-ui');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const toolbar = (page: Page) => page.locator('main header').first();
const deployPill = (page: Page) => toolbar(page).locator('[data-deploy-phase]');
const mainStep = (page: Page) => toolbar(page).locator('[data-branch-step]');

const pr = (state: string, sha: string): object => ({ number: 7, url: 'https://github.com/bob/api/pull/7', state, title: 'Protect the payments routes', isDraft: false, reviewDecision: '', mergeable: 'UNKNOWN', autoMergeRequest: null, statusCheckRollup: [], mergedAt: new Date().toISOString(), mergeCommit: { oid: sha } });

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd }).toString();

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

test('the deploy after a merge: live, deployed, failed with Investigate Deploy', async ({ page }) => {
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

  // Open first (as it is before a merge), then merged on GitHub.
  await showPr(page, 'OPEN', 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12');
  await expect(toolbar(page).locator('[data-branch-state]')).toContainText('#7', { timeout: 20_000 });
  await showPr(page, 'MERGED', 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12');
  // Going: one line, done/total, and the pipeline a click away.
  await expect(deployPill(page)).toHaveAttribute('data-deploy-phase', 'running', { timeout: 30_000 });
  await expect(deployPill(page)).toContainText('Deploying');
  await expect(deployPill(page)).toContainText(/\d+\/6/);
  // About how long is left, from the demo's last deploys of main.
  await expect(deployPill(page)).toContainText(/~\dm|<1m/);
  await expect(deployPill(page)).toContainText('#7');
  await page.screenshot({ path: path.join(SHOTS, '01-deploying-pill.png'), clip: { x: 0, y: 0, width: 1500, height: 120 } });
  await deployPill(page).click();
  const panel = page.locator('[data-deploy-panel]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-stage]')).toHaveCount(5);
  await expect(panel.locator('[data-stage="build"]')).toBeVisible();
  await expect(panel).toContainText('of usually');
  await expect(panel).toContainText(' left');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, '02-deploying-pipeline.png') });
  await page.keyboard.press('Escape');

  // Over already: Deployed, how long it took, and where it runs.
  await showPr(page, 'MERGED', 'ad12cd34ef56ab12cd34ef56ab12cd34ef56ab12');
  await expect(deployPill(page)).toHaveAttribute('data-deploy-phase', 'deployed', { timeout: 20_000 });
  await expect(deployPill(page)).toContainText('Deployed');
  await deployPill(page).click();
  await expect(panel).toContainText('Live at');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, '03-deployed.png') });
  await page.keyboard.press('Escape');

  // Failed: the pill says so, and Investigate Deploy leads (it asks first).
  await showPr(page, 'MERGED', 'fd12cd34ef56ab12cd34ef56ab12cd34ef56ab12');
  await expect(deployPill(page)).toHaveAttribute('data-deploy-phase', 'failed', { timeout: 20_000 });
  await expect(deployPill(page)).toContainText('Deploy failed');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'investigate_deploy');
  await expect(mainStep(page)).toHaveText('Investigate Deploy…');
  await page.screenshot({ path: path.join(SHOTS, '04-failed-pill.png'), clip: { x: 0, y: 0, width: 1500, height: 120 } });
  await deployPill(page).click();
  await expect(panel.locator('[data-stage="deploy"]')).toHaveAttribute('data-stage-tone', 'failed');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, '05-failed-pipeline.png') });
  await page.keyboard.press('Escape');
  await mainStep(page).click();
  await expect(page.getByText('Ask your agent to investigate the deploy?')).toBeVisible();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, '06-investigate-confirm.png') });
});
