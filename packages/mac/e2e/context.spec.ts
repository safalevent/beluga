import { expect, test, type Page } from './fixtures.js';

/**
 * The context meter beside the send button, Compact now, auto-compact when a conversation is
 * nearly full, and the divider each compaction leaves in the chat (the messages all stay; the
 * divider opens to show what Claude kept). The demo seeds each conversation's fill level and its
 * Claude fills the window as it works (src/demo.ts, src/agent/mock-context.ts).
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const meter = (page: Page) => page.locator('[data-context-meter]');
const popover = (page: Page) => page.getByRole('dialog', { name: 'Context window' });
const dividers = (page: Page) => page.locator('[data-compact-divider]');

async function open(page: Page, name: string, project = 'bob-api'): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: project }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name, exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('Compact now leaves a divider that opens to show what Claude kept', async ({ page }) => {
  await open(page, 'How do deploys work?');
  await meter(page).click();
  await popover(page).getByRole('button', { name: 'Compact Now' }).click();
  // Compacting shows in the meter, then the divider lands (a manual one says "Context compacted").
  const divider = dividers(page).filter({ hasText: 'Context compacted' }).last();
  await expect(divider).toHaveAttribute('data-compact-divider', 'done', { timeout: 15_000 });
  await expect(divider).toContainText(/Context compacted · \d+k → \d+k tokens · \d{1,2}:\d{2}/);
  const already = (await dividers(page).count()) - 1;
  const toggle = divider.getByRole('button');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  // The summary opens in a wide sheet that scrolls, not inline in the chat.
  const sheet = page.getByRole('dialog', { name: 'What your agent kept' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('Open tasks')).toBeVisible();
  await expect(sheet.getByText(/requireUser\(\)/).first()).toBeVisible();
  expect((await sheet.boundingBox())!.width).toBeGreaterThan(700);
  await expect(divider.getByText('Open tasks')).toHaveCount(0);
  // Each divider opens on its own (the chat behind the sheet is hidden from roles), and Escape closes it.
  if (already) await expect(dividers(page).first().locator('button')).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});
