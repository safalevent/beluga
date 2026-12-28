import { expect, test, type Page } from './fixtures.js';

/**
 * Claude's steps open to show what ran and what came back (the demo's Claude records realistic
 * tool calls and a stretch of thinking), and a message you send flies from the box into the chat.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');

async function openWorkspace(page: Page, name: string, project = 'bob-api'): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: project }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name, exact: true }).click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name));
}

const flights = (page: Page) => page.evaluate(() => (window as unknown as { flights: number }).flights);

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

/** Sends a message and waits for its answer (not an earlier one in the same chat). */
async function answer(page: Page, text: string) {
  const done = page.locator('[data-turn="done"]');
  const before = await done.count();
  await send(page, text);
  await expect(done).toHaveCount(before + 1, { timeout: 30_000 });
  return done.last();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('once Claude answers, its steps fold away; Show Steps opens them, and Hide Steps folds them again', async ({ page }) => {
  await openWorkspace(page, 'new-hero', 'landing');
  const card = await answer(page, 'run the tests please');
  // The answer stands on its own: no steps, no "Done in 2m".
  await expect(card.getByRole('list', { name: "The agent's steps" })).toHaveCount(0);
  await expect(card).not.toContainText(/Done in|steps ·/);
  await card.hover();
  await card.getByRole('button', { name: 'Show Steps' }).click();
  const steps = card.getByRole('list', { name: "The agent's steps" });
  await expect(steps).toBeVisible();
  await card.hover();
  await card.getByRole('button', { name: 'Hide Steps' }).click();
  await expect(steps).toHaveCount(0);
});

const slid = (page: Page) => page.evaluate(() => (window as unknown as { slid: string[] }).slid);
