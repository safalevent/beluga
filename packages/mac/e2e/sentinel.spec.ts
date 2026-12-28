import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { details, openOne } from './helpers.js';

/**
 * Sentinel (docs/sentinel-bots.md) on the demo's eleven sentinels: the pod, Morning brief's chat and
 * Run Now, a question answered, one that sets itself up, its Details, a run's page with its report, the merge waiting on Fix what broke, and the event
 * triggers (Uptime guard's page, the webhook's URL), then a recipe made and turned on (Nightly
 * tests, with the sentinel that runs after it fails); then numbers (§10): Stripe revenue's Numbers
 * card and its chart over time, the Keep the numbers step; then the section's three tabs
 * (Sentinels · Dashboard · Chat), the Dashboard with every kind of tile, the widgets, one asked for by description
 * making a draft sentinel, and the Sentinel chat (§12) with a delete you ask for. Screenshots
 * in light and dark go to .beluga/scratch/sentinel-*.png.
 */

const shots = path.join(import.meta.dirname, '..', '..', '..', '.beluga', 'scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page: Page) => page.locator('main');

async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // Charts draw in for a moment (recharts' animation): the picture waits for them.
    await page.waitForTimeout((await page.locator('.recharts-surface').count()) ? 1600 : 150);
    await page.screenshot({ path: path.join(shots, `sentinel-${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function openList(page: Page): Promise<void> {
  await page.goto('/');
  await sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Pod/ }).click();
  // It opens on the dashboards; the list is the other view.
  await main(page).getByRole('tablist', { name: 'Show', exact: true }).getByRole('tab', { name: 'Whales' }).click();
  await expect(main(page).locator('[data-sentinel]').first()).toBeVisible({ timeout: 20_000 });
}

test.describe.configure({ mode: 'serial' });

test('a run that waits for you: Merge', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Fix what broke');
  await details(page, 'Runs');
  await main(page).getByRole('region', { name: 'History' }).locator('[data-run]').filter({ has: page.getByRole('img', { name: 'Needs you' }) }).first().click();
  const decide = main(page).getByTestId('sentinel-decide');
  await expect(decide).toContainText('Pull request #53 waits for you');
  await shoot(page, 'merge');
  await decide.getByRole('button', { name: 'Merge' }).click();
  await expect(main(page).getByRole('heading', { name: 'Merged #53' })).toBeVisible();
  await expect(decide).toHaveCount(0);
  await shoot(page, 'merge-done');
});

test('tell a new one what to do: it is there at once, sets itself up in its chat, and sleeps until you turn it on', async ({ page }) => {
  await openList(page);
  await main(page).getByRole('listitem', { name: 'New Whale' }).click();
  const box = main(page).getByRole('textbox', { name: 'What should a new whale do?' });
  await box.fill('Every weekday at 8, read yesterday’s commits and open issues, write me a brief, and make tasks for anything urgent');
  await box.press('Enter');
  await expect(main(page).locator('[data-sentinel-page]')).toBeVisible();
  await expect(main(page).getByText(/^Got it\. Every weekday at 8:00 I’ll look/)).toBeVisible({ timeout: 30_000 });
  await expect(main(page).getByRole('textbox', { name: 'What it does' })).toHaveValue('Read yesterday’s commits');
  const asleep = main(page).getByTestId('sentinel-asleep');
  await expect(asleep).toContainText('Every weekday at 8:00');
  await expect(asleep).toContainText('Nothing runs until you turn');
  await shoot(page, 'new-one');
  await details(page, 'Steps');
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('Every weekday at 8:00');
  await asleep.getByRole('button', { name: 'Turn On' }).click();
  await expect(asleep).toHaveCount(0);
});
