import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * GitHub Actions: the demo's pretend runs (acme/bob-api) on a project's home, live; a run's page
 * with its workflow as a graph and its jobs and steps; a failed job's log; and Actions'
 * Workflows, each file drawn as a graph.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page: Page) => page.locator('main');
/** Screenshots for the task's proof (BELUGA_SHOTS: a folder), skipped otherwise. */
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.BELUGA_SHOTS) await page.screenshot({ path: path.join(process.env.BELUGA_SHOTS, name) });
};

async function openHome(page: Page): Promise<void> {
  await page.goto('/');
  await sidebar(page).getByText('bob-api', { exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'bob-api' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('Actions: every run, and each workflow drawn as a graph', async ({ page }) => {
  await openHome(page);
  await main(page).getByRole('button', { name: 'Show All Runs' }).click();
  await expect(page.getByRole('button', { name: 'Project: bob-api' })).toBeVisible();
  await expect(main(page).locator('[data-run]')).toHaveCount(5);
  await shot(page, '04-actions-runs.png');
  await page.getByRole('tab', { name: 'Workflows' }).click();
  await expect(main(page).getByRole('region', { name: 'CI' })).toBeVisible();
  await expect(main(page).getByRole('figure', { name: 'Graph: CI' })).toBeVisible();
  await expect(main(page).getByRole('figure', { name: 'Graph: Nightly' })).toBeVisible();
  await expect(main(page).locator('.react-flow__node li', { hasText: 'npm run lint' }).first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1_500);
  await shot(page, '05-actions-workflows.png');
});
