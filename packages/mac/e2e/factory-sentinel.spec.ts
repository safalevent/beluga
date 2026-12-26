import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { details, inPod, openOne } from './helpers.js';

/**
 * A sentinel on a factory (docs/factory.md, Sentinels), in the demo's factory scene: yours is on your
 * own Sentinel page with its place, its page has a model and fallbacks per step and who sees it, its
 * run says what did each step; a teammate's shows only once you follow it. Screenshots, light and
 * dark, go to .beluga/scratch/factory-sentinel-*.png.
 */

test.use({ demoScene: 'factory' });

const shots = path.join(import.meta.dirname, '..', '..', '..', '.beluga', 'scratch');
const main = (page: Page) => page.locator('main');

async function shoot(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shots, `factory-sentinel-${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('yours on a factory, and one a teammate shares', async ({ page }) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(15_000);
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await sidebar.getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  await page.locator('[data-factory-invite]').first().getByRole('button', { name: 'Join…' }).click({ timeout: 30_000 });
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await sidebar.getByRole('button', { name: /^Pod/ }).click();
  await main(page).getByRole('tab', { name: 'Whales' }).click();
  const mine = inPod(page, 'Nightly build and tests');
  await expect(mine).toContainText('build-box', { timeout: 8_000 });
  await expect(inPod(page, 'Preview deploys')).toHaveCount(0);
  // Only now, in a factory, it is offered to keep them going there.
  await expect(main(page).getByRole('switch', { name: /^Keep them going/ })).toBeVisible();
  await mine.scrollIntoViewIfNeeded();
  await shoot(page, 'list');

  // Its page: each step's own model, and who takes over.
  await mine.click();
  await details(page, 'Steps');
  const steps = main(page).getByRole('region', { name: 'Steps' });
  await steps.getByRole('listitem').nth(1).getByRole('button', { name: 'Show its fields' }).click();
  await expect(steps.getByRole('combobox', { name: 'Agent and model', exact: true })).toContainText('qwen3-coder:30b');
  await expect(steps.locator('[data-fallback]')).toHaveCount(2);
  await steps.locator('[data-fallback="2"]').scrollIntoViewIfNeeded();
  await shoot(page, 'page');
  await steps.locator('[data-fallback="2"]').getByRole('button', { name: 'Remove this fallback' }).click();
  await expect(steps.locator('[data-fallback]')).toHaveCount(1);

  // A step's output to a dashboard, in the middle of the pipeline; the tile leads back to it.
  await steps.getByRole('listitem').nth(1).hover();
  await steps.getByRole('button', { name: 'Show “Read what failed” on a dashboard' }).click();
  await page.getByRole('menuitem', { name: 'Ops' }).or(page.getByRole('menuitemcheckbox', { name: 'Ops' })).click();
  await steps.locator('[data-shows-on="Ops"]').click();
  await expect(main(page).getByRole('button', { name: 'Dashboard: Ops' })).toBeVisible();
  await main(page).getByText('Read what failed').first().scrollIntoViewIfNeeded();
  await shoot(page, 'dashboard');
  // The tile's way back to its step; and Back, to the dashboard and to the page before it.
  const tile = main(page).locator('[data-tile]').filter({ hasText: 'Read what failed' });
  await tile.hover();
  await tile.getByRole('button', { name: /^More for / }).click();
  await page.getByRole('menuitem', { name: 'More', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Open Its Step, “Read what failed”' }).focus();
  await page.keyboard.press('Enter');
  await expect(steps.locator('[data-fallback]')).toHaveCount(1);
  await main(page).getByRole('button', { name: 'Go back' }).click();
  await expect(main(page).getByRole('button', { name: 'Dashboard: Ops' })).toBeVisible();
  await main(page).getByRole('button', { name: 'Go back' }).click();
  // A step goes in between two others.
  await details(page, 'Steps');
  await steps.getByRole('button', { name: 'Add a step before “Write the brief”' }).click();
  await page.getByRole('menuitem', { name: /^Notify me/ }).click();
  await expect(steps.locator('[data-step]')).toHaveCount(5);
  await expect(steps.locator('[data-step]').nth(2)).toHaveAttribute('data-step', 'notify');
  await main(page).getByRole('button', { name: 'Change when it runs' }).click();
  await shoot(page, 'pipeline');

  // Locked: only you change it. Unlocked, everyone there does, and it leaves your accounts; locked again, it stays off them until you say so.
  await details(page, 'Limits');
  await expect(main(page).getByRole('combobox', { name: 'Who sees it' })).toContainText('Only me');
  await main(page).getByRole('button', { name: 'Locked', exact: true }).click();
  const ask = page.getByRole('dialog', { name: 'Unlock “Nightly build and tests”?' }).or(page.getByRole('alertdialog', { name: 'Unlock “Nightly build and tests”?' }));
  await expect(ask).toContainText('It stops using your sign-ins');
  await shoot(page, 'unlock');
  await ask.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(main(page).getByRole('button', { name: 'Unlocked', exact: true })).toBeVisible();
  await expect(main(page).getByRole('combobox', { name: 'Who sees it' })).toContainText('My team');
  await details(page, 'Steps');
  await expect(steps.locator('[data-step]').nth(3)).toContainText('build-box’s Claude Max');
  await shoot(page, 'unlocked');
  await main(page).getByRole('button', { name: 'Unlocked', exact: true }).click();
  await main(page).getByTestId('sentinel-team-accounts').getByRole('button', { name: 'Use My Accounts' }).click();
  await expect(main(page).getByTestId('sentinel-team-accounts')).toHaveCount(0);
  await expect(steps.locator('[data-step]').nth(3)).toContainText('Your Claude');

  // The night its local model was down.
  await details(page, 'Runs');
  await main(page).getByRole('region', { name: 'History' }).getByText('checkout.spec.ts was slow again').click();
  await expect(main(page).locator('[data-tried]')).toContainText('doesn’t answer');
  await shoot(page, 'run');

  // Mia's: one folded line until you follow it; then with yours, and nothing in it is yours to change.
  await sidebar.locator('[data-all-sentinels]').click();
  await main(page).getByRole('button', { name: /^Shared by your team/ }).click();
  const shared = (name: string) => main(page).getByRole('region', { name: 'Shared by your team' }).getByRole('listitem').filter({ hasText: name });
  await shared('Preview deploys').scrollIntoViewIfNeeded();
  await shoot(page, 'shared');
  await shared('Preview deploys').getByRole('button', { name: 'Follow' }).click();
  await openOne(page, 'Preview deploys');
  await expect(main(page).getByTestId('sentinel-followed')).toBeVisible();
  await expect(main(page).getByRole('button', { name: 'Run Now' })).toHaveCount(0);
  await shoot(page, 'followed');

  // The one she unlocked is yours to change and run too, and says who changed it last; deleting it stays hers.
  await sidebar.locator('[data-all-sentinels]').click();
  if (!(await shared('Release notes').isVisible())) await main(page).getByRole('button', { name: /^Shared by your team/ }).click();
  await shared('Release notes').getByRole('button', { name: 'Follow' }).click();
  await openOne(page, 'Release notes');
  await expect(main(page).getByRole('button', { name: 'Unlocked', exact: true })).toBeDisabled();
  await details(page, 'Limits');
  await expect(main(page).getByRole('region', { name: 'Limits' })).toContainText('by Theo');
  await main(page).getByRole('button', { name: 'Run Now' }).click();
  await shoot(page, 'theirs-unlocked');
  await main(page).locator('[data-sentinel-page] header').getByRole('button', { name: /^More for / }).click();
  await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Delete/ })).toHaveCount(0);
});
