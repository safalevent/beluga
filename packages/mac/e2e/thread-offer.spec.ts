import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';

/**
 * The thread offer (BLG-1252): with Agent threads off, a chat in a main folder that needs a change
 * asks you how, on the question card: Start a thread (the chat stays, a thread does the change and
 * Agent threads turns on) or Move this chat (as before). Screenshots go to $BELUGA_SHOTS_DIR when set.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const shots = process.env.BELUGA_SHOTS_DIR;

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('Start a thread keeps the chat, starts a thread in the project and turns threads on', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await sidebar(page).getByText('bob-api', { exact: true }).first().click();
  await page.getByRole('tab', { name: 'Just Ask' }).click();
  await page.getByLabel('Question about bob-api').fill('Fix the typo in the README');
  await page.getByLabel('Question about bob-api').press('Enter');

  // The card: two ways, the thread first.
  const thread = page.getByRole('button', { name: /Start a thread/ });
  await expect(thread).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: /Move this chat/ })).toBeVisible();
  await expect(page.getByText('This chat can’t change the main folder of bob-api. Where should the change happen?')).toBeVisible();
  await shot(page, '01-offer-card');
  expect(client.store.getState().prefs.agentThreads).toBe(false);

  await thread.click();
  // The chat stays where it is (questions only), and its thread is in the panel.
  await expect.poll(() => client.store.getState().prefs.agentThreads, { timeout: 15_000 }).toBe(true);
  await expect(page.getByRole('note', { name: 'Questions only' })).toBeVisible();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  await expect(panel(page).locator('[data-thread-row]')).toHaveCount(1, { timeout: 20_000 });
  await shot(page, '02-thread-started');
  client.close();
});
