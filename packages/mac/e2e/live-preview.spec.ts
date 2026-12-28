import { expect, test, type Page } from './fixtures.js';

/**
 * Live previews (Settings › Advanced › Experimental, BLG-769): off until you turn them on in a pane that
 * says what they change; then your agent's answer draws the component it built, live, with its
 * props filled in from its types, controls that redraw it at once, and the callbacks it fires.
 * The demo's new-hero worktree has a Hero component, built with the Mac app's own React.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)').last();
const shot = (name: string): string => `../../.beluga/scratch/${name}`;

async function openHero(page: Page): Promise<void> {
  const row = sidebar(page).getByRole('button', { name: 'new-hero', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'landing' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name: 'new-hero', exact: true }).click();
  await expect(composer(page)).toHaveAttribute('placeholder', /new-hero/);
}

/** Settings › Advanced › Experimental › Live previews on (found through Settings' search). */
async function turnOn(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('combobox', { name: 'Search settings' }).fill('live previews');
  await page.keyboard.press('Enter');
  const toggle = settings.getByRole('switch', { name: 'Live previews' });
  if ((await toggle.getAttribute('aria-checked')) === 'false') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await settings.getByRole('button', { name: 'Close' }).click();
  await expect(settings).toHaveCount(0);
}

test('The answer draws the component with props from its types; changing one redraws it, and a click shows what fired', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);

  await openHero(page);
  // This test's own answer (an earlier one may be in the chat already).
  const blocks = page.locator('[data-preview="Hero.tsx"]');
  const before = await blocks.count();
  await composer(page).fill('Show me the hero preview');
  await composer(page).press('Enter');
  await expect(blocks).toHaveCount(before + 1, { timeout: 20_000 });
  const block = blocks.nth(before);
  // Its own frame (an earlier block's may be unloaded, off screen).
  const frame = block.frameLocator('iframe[title="Preview of Hero.tsx"]');
  // Claude's props, and the rest from the types: three faces, a bar per week.
  await expect(frame.getByRole('heading', { name: 'Build together' })).toBeVisible({ timeout: 20_000 });
  await expect(frame.getByRole('img')).toHaveCount(3);
  await expect(frame.locator('.bars span')).toHaveCount(3);
  await page.screenshot({ path: shot('22-preview-in-chat.png') });

  // Props: each with its control; a choice redraws it at once.
  await block.getByRole('button', { name: 'Props' }).click();
  await expect(block.locator('[data-prop="tone"]')).toBeVisible();
  await block.locator('[data-prop="tone"]').getByRole('radio', { name: 'mint' }).click();
  await expect(frame.locator('section.hero-mint')).toBeVisible();
  await block.locator('[data-prop="title"]').getByRole('textbox').fill('Ship it together');
  await expect(frame.getByRole('heading', { name: 'Ship it together' })).toBeVisible();
  await page.screenshot({ path: shot('23-preview-props.png') });

  // A callback prop: clicking the button in the preview says what fired.
  await frame.getByRole('button', { name: 'Start free' }).click();
  await expect(block.locator('code', { hasText: 'onStart' })).toBeVisible();
  await expect(block.locator('[data-prop="onStart"]')).toContainText('Fired once');

  // Every tone side by side.
  await block.getByRole('button', { name: 'Every tone' }).click();
  await expect(frame.locator('section.hero')).toHaveCount(3);
  await page.screenshot({ path: shot('24-preview-variants.png') });
  // What you changed is kept: after a reload the preview draws with your title again.
  await page.waitForTimeout(500);
  await page.reload();
  await expect(sidebar(page)).toBeVisible();
  await openHero(page);
  const again = page.locator('[data-preview="Hero.tsx"]').last().frameLocator('iframe[title="Preview of Hero.tsx"]');
  await expect(again.getByRole('heading', { name: 'Ship it together' })).toBeVisible({ timeout: 20_000 });
});
