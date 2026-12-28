import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * One you on every device (BLG-1351), against the demo's one-you scene (src/demo.ts seedDemoOneYou,
 * src/machines/demo.ts): this Beluga was copied from Kayra’s iMac, your MacBook Air is a peer that
 * asked for a worktree here, and the build-box is offline with a message waiting for it. Each surface
 * is opened, its main action done, and shot in light and dark into .beluga/scratch/one-you/.
 * Settings › Account and the signed-out screen are walked by account.spec.ts.
 */

test.use({ demoScene: 'one-you' });

const SHOTS = path.join(import.meta.dirname, '../../../.beluga/scratch/one-you');

/** The page as it is now, in light and in dark. */
async function both(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('the copy sheet asks once, and Make It One of My Devices makes this Beluga one of your devices', async ({ page }) => {
  await page.goto('/');
  const sheet = page.getByTestId('copy-sheet');
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await expect(sheet.getByText('This Beluga was copied from Kayra’s iMac')).toBeVisible();
  await expect(sheet.getByText(/never a second you/)).toBeVisible();
  await both(page, 'copy-sheet');
  await sheet.getByRole('button', { name: 'Make It One of My Devices' }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  await both(page, 'copy-made-mine');
});
