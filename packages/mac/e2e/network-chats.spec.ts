import { expect, test, type Page } from './fixtures.js';

/**
 * Chats against the demo: chat tabs, files shared Mac to Mac, and
 * Claudes that answer only when asked (bob's and mia's are simulated on their pretend Macs,
 * yours by the demo backend). Turns the network on first and off at the end, so the other
 * specs see the sidebar as before.
 */

test.describe.configure({ mode: 'serial' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const channel = (page: Page, name: string) => sidebar(page).getByRole('button', { name: new RegExp(`^Channel ${name}\\b`) });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Chats' });
/** SHOTS=<folder>: save screenshots there (menus get a moment to finish fading in). */
const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOTS) return;
  // Screenshots only: let animations settle so the picture is still.
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('turning the network on shows your channels, and a channel opens as a tab you can close', async ({ page }) => {
  const card = sidebar(page).getByRole('group', { name: 'Talk with friends' });
  if (await card.isVisible()) await card.getByRole('button', { name: 'Turn On' }).click();
  await expect(channel(page, 'launch')).toBeVisible({ timeout: 30_000 });
  await channel(page, 'launch').click();
  await expect(tabs(page).getByRole('tab', { name: 'launch' })).toHaveAttribute('aria-selected', 'true');
  await expect(tabs(page).getByRole('button', { name: 'Close launch' })).toBeVisible();
});

test('Claude answers only when asked: everyone’s Claude answers from their own Mac', async ({ page }) => {
  await channel(page, 'launch').click();
  const log = page.getByRole('log', { name: 'Channel launch' });
  const box = page.getByRole('textbox', { name: 'Message launch' });
  // A plain message: no Claude says anything.
  await box.fill('Coffee first?');
  await box.press('Enter');
  await expect(log).toContainText('Sounds good, see you there.', { timeout: 15_000 });
  await expect(log.locator('[data-claude="true"]')).toHaveCount(0);

  // With others here: Ask: your Claude is yours; the chevron picks everyone's or one person's.
  await page.getByRole('button', { name: 'Ask Someone Else’s Agent' }).click();
  await expect(page.getByRole('menuitem', { name: /^bob’s Agent/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^mia’s Agent/ })).toBeVisible();
  await shot(page, 'chat-ask-menu');
  await page.getByRole('menuitem', { name: /^Everyone’s Agent/ }).click();
  await expect(page.getByText('Asking everyone’s agent')).toBeVisible();
  await box.fill('Are we ready to ship on Friday?');
  await page.getByRole('button', { name: 'Send and asking everyone’s agent' }).click();
  await expect(log).toContainText('Asked everyone’s agent');
  await expect(log.getByText('bob’s Claude', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(log.getByText('mia’s Codex', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(log.getByText('Your Claude', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(log.locator('[data-claude="true"]')).toHaveCount(3);

  // No words needed: your Claude reads the conversation and answers.
  await page.getByRole('button', { name: 'Ask: your agent', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ask: your agent', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Send and asking your agent' }).click();
  await expect(log.locator('[data-claude="true"]')).toHaveCount(4, { timeout: 20_000 });
  await shot(page, 'chat-claudes');
});
