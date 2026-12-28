import { expect, test, type Page } from './fixtures.js';

/**
 * Calls in a conversation (BLG-706) against the demo: bob and mia are real Macs on the demo's
 * network that pick up when you call; their voices and screens are played by the window (the call
 * says `demo`). The call stays in the conversation, the same chat beside it.
 */

test.describe.configure({ mode: 'serial' });
test.use({ permissions: ['microphone'], launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const channel = (page: Page, name: string) => sidebar(page).getByRole('button', { name: new RegExp(`^Channel ${name}\\b`) });
const strip = (page: Page) => page.getByRole('region', { name: 'Call', exact: true });
/** SHOTS=<folder>: save screenshots there. */
const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOTS) return;
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const card = sidebar(page).getByRole('group', { name: 'Talk with friends' });
  if (await card.isVisible()) await card.getByRole('button', { name: 'Turn On' }).click();
  await expect(channel(page, 'launch')).toBeVisible({ timeout: 30_000 });
});

test('a channel call: ring, they pick up, mute, and the chat stays the same chat', async ({ page }) => {
  test.skip(process.env.BELUGA_DEMO_SCENE === 'call', 'bob rings first in the call scene');
  await channel(page, 'launch').click();
  await page.getByRole('button', { name: 'Call #launch' }).click();
  await expect(strip(page)).toBeVisible();
  await shot(page, '01-ringing-out');
  // bob and mia pick up (core/calls/demo.ts).
  await expect(strip(page).getByRole('listitem')).toHaveCount(3, { timeout: 15_000 });
  await shot(page, '02-in-call');
  // What you write is a message in the same chat.
  const box = page.getByRole('textbox', { name: /Message/ });
  await box.fill('Can you all hear me?');
  await box.press('Enter');
  await expect(page.getByRole('log', { name: 'Channel launch' })).toContainText('Can you all hear me?');
  await strip(page).getByRole('button', { name: 'Mute' }).click();
  await expect(strip(page).getByRole('button', { name: 'Unmute' })).toBeVisible();
  await strip(page).getByRole('button', { name: 'Unmute' }).click();
  // Cameras: bob's comes on as he picks up; yours with one click. Faces show under the strip.
  await strip(page).getByRole('button', { name: 'Turn Camera On' }).click();
  const faces = page.getByRole('list', { name: 'Cameras' });
  await expect(faces.getByRole('listitem')).toHaveCount(2, { timeout: 10_000 });
  await expect(faces.getByRole('figure', { name: 'Your camera' })).toBeVisible();
  await shot(page, '02b-cameras');
  // Face to face: bob fills the window, you're in the corner; Esc comes back to the chat.
  await faces.getByRole('button', { name: 'Face to Face', exact: true }).click();
  const faceView = page.getByRole('region', { name: 'Face to face' });
  await expect(faceView).toBeVisible();
  await expect(faceView.getByRole('figure', { name: 'bob’s camera' })).toBeVisible();
  await shot(page, '02c-face-to-face');
  await page.keyboard.press('Escape');
  await expect(faceView).toHaveCount(0);
  await strip(page).getByRole('button', { name: 'Turn Camera Off' }).click();
  await expect(faces.getByRole('listitem')).toHaveCount(1);

  // Elsewhere in Beluga, the call is a pill in the sidebar; one click goes back.
  await sidebar(page).getByRole('button', { name: /^Overview/ }).first().click();
  const pill = sidebar(page).getByRole('region', { name: /^Call in #launch/ });
  await expect(pill).toBeVisible();
  await shot(page, '03-sidebar-pill');
  await pill.getByRole('button').first().click();
  await expect(strip(page)).toBeVisible();
});
