import { expect, test, type Page } from './fixtures.js';

/**
 * The card above the message box (BLG-76): Mute on the card leaves a chip ("1 waiting · muted")
 * with Show and Unmute, and the mute stays after a reload. Settings › Notifications turns the card
 * off everywhere: a chip with Show takes its place.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)').first();
const chip = (page: Page) => page.getByRole('status', { name: 'Asks waiting' });
const SHOTS = process.env.BELUGA_SHOTS;
const shot = async (page: Page, name: string): Promise<void> => void (SHOTS ? await page.screenshot({ path: `${SHOTS}/${name}.png` }) : undefined);

async function openChat(page: Page, name: string): Promise<void> {
  await expect(sidebar(page)).toBeVisible();
  const row = sidebar(page).getByRole('button', { name, exact: true }).first();
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'landing' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(`${name}|your own answer`));
}

async function askedIn(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await openChat(page, name);
  // The daemon is shared by every test: a question asked before still waits here.
  if (await page.getByText('1 of 3').isVisible().catch(() => false)) return;
  await composer(page).fill('Ask me a few questions about auth first');
  await composer(page).press('Enter');
  await expect(page.getByText('1 of 3')).toBeVisible({ timeout: 30_000 });
}

async function setCard(page: Page, on: boolean): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await settings(page).getByRole('button', { name: 'Notifications', exact: true }).click();
  const toggle = settings(page).getByRole('switch', { name: 'Show the card above the message box' });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
  await toggle.scrollIntoViewIfNeeded();
  if (!on) await shot(page, '05-setting-off');
  await page.keyboard.press('Escape');
  await expect(settings(page)).toHaveCount(0);
}

test('Mute hides the card behind a chip, Show opens it, the mute stays after a reload, and Unmute brings it back', async ({ page }) => {
  test.setTimeout(90_000);
  await askedIn(page, 'new-hero');
  const mute = page.getByRole('button', { name: 'Mute', exact: true });
  await expect(mute).toBeVisible();
  await shot(page, '01-card-with-mute');

  await mute.click();
  await expect(chip(page)).toContainText('1 waiting · muted');
  await expect(page.getByText('1 of 3')).toHaveCount(0);
  await shot(page, '02-chip-muted');

  await chip(page).getByRole('button', { name: 'Show' }).click();
  await expect(page.getByText('1 of 3')).toBeVisible();
  await shot(page, '03-shown-from-chip');
  // Opened from the chip, then left for another chat: back here it's the chip again.
  await sidebar(page).getByRole('button', { name: /^bob · / }).first().click();
  await expect(page.getByText('1 of 3')).toHaveCount(0);
  await openChat(page, 'new-hero');
  await expect(chip(page)).toBeVisible();
  await chip(page).getByRole('button', { name: 'Show' }).click();
  await page.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(chip(page)).toBeVisible();

  // Kept in the daemon: a reload shows the chip again.
  await page.reload();
  await openChat(page, 'new-hero');
  await expect(chip(page)).toContainText('muted', { timeout: 15_000 });

  await chip(page).getByRole('button', { name: 'Unmute' }).click();
  await expect(page.getByText('1 of 3')).toBeVisible();
  await expect(chip(page)).toHaveCount(0);
  await shot(page, '04-unmuted');
});

test('the card turned off in Settings › Notifications: a chip with Show, and no Unmute', async ({ page }) => {
  test.setTimeout(90_000);
  await askedIn(page, 'new-hero');
  try {
    await setCard(page, false);
    await expect(chip(page)).toContainText('1 waiting');
    await expect(chip(page).getByRole('button', { name: 'Unmute' })).toHaveCount(0);
    await shot(page, '06-chip-setting-off');
    await chip(page).getByRole('button', { name: 'Show' }).click();
    await expect(page.getByText('1 of 3')).toBeVisible();
  } finally {
    // The daemon is shared by every test: the card goes back on.
    await setCard(page, true);
  }
  await expect(page.getByText('1 of 3')).toBeVisible();
});
