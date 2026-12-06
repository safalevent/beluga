import { expect, test } from './fixtures.js';

/** A command picked from the / list shows as a chip at the start of the box (BLG-1187). */

test('a picked / command is a chip; Backspace takes it whole', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'Group chat' }).click();
  const box = page.locator('main textarea').last();
  await box.fill('/mod');
  const list = page.getByRole('listbox', { name: 'Suggestions' });
  await list.getByRole('option').filter({ hasText: '/model' }).first().click();
  await expect(box).toHaveValue('/model ');
  const chip = page.locator('[data-command-chip="/model"]');
  await expect(chip).toBeVisible();
  await box.pressSequentially('opus');
  await expect(chip).toBeVisible();
  await box.screenshot({ path: '../../.beluga/scratch/02-command-chip-box.png' });
  // Unknown names stay words.
  await box.fill('/nothing-here hi');
  await expect(page.locator('[data-command-chip]')).toHaveCount(0);
  // Backspace right after the chip takes "/model " whole.
  await box.fill('/model ');
  await box.press('End');
  await box.press('Backspace');
  await expect(box).toHaveValue('');
});
