import path from 'node:path';
import { expect, test } from './fixtures.js';

/**
 * Tests and builds take turns (BLG-1212): Settings › Agent › Tests and builds picks a preset, or your
 * own numbers with Custom, and says what this Mac gets and what runs now. Saved through session.setPrefs.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');

test('Tests and builds: presets, Custom’s sliders and Off', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('Meta+,');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const search = dialog.getByRole('combobox', { name: 'Search settings' });
  await search.fill('Take turns on this Mac');
  await page.keyboard.press('Enter');

  const group = dialog.locator('[data-setting-group]').filter({ hasText: 'Take turns on this Mac' });
  await expect(group).toBeVisible();
  const presets = group.getByRole('radiogroup', { name: 'Tests and builds' });
  // Auto by default, with what this Mac gets in words.
  await expect(presets.getByRole('radio', { name: /Auto/ })).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByText(/at once, \d+ workers? each \(\d+ GB, \d+ cores\)/)).toBeVisible();
  await expect(group.getByText(/Nothing heavy running now|running now:/)).toBeVisible();
  await group.scrollIntoViewIfNeeded();
  await group.screenshot({ path: path.join(SHOTS, 'heavy-work-1-auto.png') });

  // Custom starts from what the preset gave, so nothing changes until a slider moves.
  const auto = (await group.getByText(/at once, \d+ workers? each/).textContent()) ?? '';
  await presets.getByRole('radio', { name: /Custom/ }).click();
  await expect(group.getByText(/at once, \d+ workers? each/)).toHaveText(auto);
  await expect(group.getByRole('slider', { name: 'Runs at once' })).toBeVisible();
  await expect(group.getByRole('slider', { name: 'Workers each' })).toBeVisible();
  await group.screenshot({ path: path.join(SHOTS, 'heavy-work-2-custom.png') });

  await presets.getByRole('radio', { name: /Off/ }).click();
  await expect(group.getByText(/^Not limited/)).toBeVisible();
  await expect(group.getByRole('slider')).toHaveCount(0);
  await group.screenshot({ path: path.join(SHOTS, 'heavy-work-3-off.png') });
});
