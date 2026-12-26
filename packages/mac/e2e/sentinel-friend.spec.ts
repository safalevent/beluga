import path from 'node:path';
import { expect, test } from './fixtures.js';

/** A whale for two (docs/sentinel-bots.md, Shared with a friend): bob offers one, you accept it, and what it finds comes to you too; you share one of yours. Needs the demo's whale scene (BELUGA_DEMO_SCENE=whale). */

const shots = path.join(import.meta.dirname, '..', '..', '..', '.beluga', 'scratch');

test.skip(process.env.BELUGA_DEMO_SCENE !== 'whale', 'needs BELUGA_DEMO_SCENE=whale');

test('offer, accept, and a report on both sides', async ({ page }) => {
  const main = page.locator('main');
  const shoot = async (name: string): Promise<void> => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(shots, `whale-${name}-${colorScheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Pod/ }).click();
  await main.getByRole('tablist', { name: 'Show', exact: true }).getByRole('tab', { name: 'Whales' }).click();
  const offer = main.locator('[data-whale-offer]');
  await expect(offer).toContainText('Plucky Doris', { timeout: 20_000 });
  await expect(offer).toContainText('STAGING_KEY');
  // It is in the sidebar's Needs You too, wherever you are.
  await expect(page.getByRole('list', { name: 'From your friends' })).toContainText('bob shares it with you');
  await offer.getByRole('button', { name: /See which are live/ }).click();
  await expect(offer).toContainText('https://staging.example.com/version');
  await offer.getByRole('button', { name: /See which are live/ }).click();
  await shoot('offer');
  await offer.getByRole('button', { name: 'Accept' }).click();

  // It lands, its page opens, and what it found on bob's computer comes here.
  await expect(main.locator('[data-sentinel-page]')).toBeVisible();
  await expect(main.locator('[data-ran-by="bob"]')).toBeVisible({ timeout: 15_000 });
  await expect(main).toContainText('Two changes went live');
  await main.getByRole('button', { name: 'Details', exact: true }).click();
  const lives = main.locator('[data-with-friend="bob"]');
  await lives.scrollIntoViewIfNeeded();
  await expect(lives).toContainText('STAGING_KEY');
  await shoot('shared');

  // What it lacks is asked for with a tap. Then bob changes it: the time counts, the prompt waits for a yes.
  await main.getByRole('group', { name: /I need the variable STAGING_KEY/ }).getByRole('button', { name: 'Ask bob for It' }).click();
  await expect(main).toContainText('bob sent STAGING_KEY', { timeout: 15_000 });
  const change = main.locator('[data-whale-change]');
  await expect(change).toContainText('Add who made each change', { timeout: 15_000 });
  await expect(main).toContainText('Every day at 8:30');
  await shoot('change');
  await change.getByRole('button', { name: 'Use It' }).click();
  await expect(change).toHaveCount(0);

  // One of yours: mia is asked, and accepts.
  await main.page().getByRole('navigation', { name: 'Sidebar' }).locator('[data-all-sentinels]').click();
  const mine = main.locator('[data-sentinel]').filter({ hasText: 'Stripe revenue' }).first();
  await mine.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Share with a Friend/ }).click();
  await page.getByRole('button', { name: 'Share with mia' }).click();
  await expect(mine.locator('[data-shared="mia"]')).toHaveText(/mia$/, { timeout: 15_000 });
});
