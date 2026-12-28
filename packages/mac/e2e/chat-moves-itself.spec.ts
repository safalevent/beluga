import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';
import { showChats } from './helpers.js';

/**
 * A chat gets a worktree of the project it needs to change, and stays the same chat: its history,
 * its place in Chats and a chip for the project. The worktree has no row of its own. Asking
 * where when the project isn't clear is a Beluga card (with New project). BELUGA_SHOTS_DIR=<folder> saves screenshots.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** The chat a message of yours went to (startChat answers nothing over the socket). */
async function chatOf(client: SocketClient, text: string): Promise<string> {
  let id = '';
  await expect.poll(() => (id = client.store.getState().log.find((l) => l.type === 'chat' && l.text === text)?.channel.replace(/^ws:/, '') ?? ''), { timeout: 15_000 }).not.toBe('');
  return id;
}
const shots = process.env.BELUGA_SHOTS_DIR;

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('a chat with no project gets a worktree of the project it names, and stays the same chat', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Fix the typo in the README of bob-api');
  const id = await chatOf(client, 'Fix the typo in the README of bob-api');
  // Its agent's move never opens the chat, so a page the dev server reloaded on its first run is opened again here.
  await expect(async () => {
    await sidebar(page).getByRole('button', { name: 'Fix the typo in the README of bob-api', exact: true }).first().click();
    await expect(page.getByRole('main').locator('[data-turn="done"]')).toHaveCount(1, { timeout: 5_000 });
  }).toPass({ timeout: 45_000 });
  // One request, one card, though it ran as two turns: getting the worktree is among its steps.
  await expect(page.getByRole('main').locator('[data-turn]')).toHaveCount(1);
  await page.getByRole('main').locator('[data-turn]').hover();
  await page.getByRole('main').getByRole('button', { name: 'Show Steps' }).click();
  await page.getByRole('main').getByRole('button', { name: /earlier steps/ }).click();
  await expect(page.getByRole('main').locator('[data-turn] [data-step]', { hasText: /Working in bob-api · branch / })).toBeVisible();
  // The same chat: what you asked is still there, and it is bob-api's now.
  await expect(page.getByRole('main').getByText('Fix the typo in the README of bob-api').first()).toBeVisible();
  await expect.poll(() => client.store.getState().projects.find((p) => p.name === 'bob-api')?.workspaces.some((w) => w.chat === id), { timeout: 15_000 }).toBe(true);
  // Its row in Chats wears the project's chip, and the worktree has no row anywhere.
  await expect(sidebar(page).locator('[data-works-in="bob-api"]').first()).toBeVisible({ timeout: 15_000 });
  const tree = client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.chat === id)!;
  await expect(sidebar(page).locator(`[data-chat-row="ws:${tree.id}"]`)).toHaveCount(0);
  await expect(page.locator('[data-worktree]').first()).toBeVisible();
  await shot(page, '01-chat-with-a-worktree');
  // One Archive on the chat takes its worktree along, and one Restore brings both back.
  const both = () => client.store.getState().projects.flatMap((p) => p.workspaces).filter((w) => w.id === id || w.id === tree.id).map((w) => Boolean(w.archived));
  await expect.poll(() => client.store.getState().log.some((l) => l.type === 'agent' && l.channel === `ws:${id}` && l.status === 'running'), { timeout: 30_000 }).toBe(false);
  await sidebar(page).locator(`[data-chat-row="ws:${id}"]`).last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Archive/ }).click();
  await shot(page, '01b-archive-the-chat');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive', exact: true }).click();
  await expect.poll(both, { timeout: 30_000 }).toEqual([true, true]);
  await expect(sidebar(page).locator(`[data-chat-row="ws:${tree.id}"]`)).toHaveCount(0);
  await client.api.workspaces.restore(id);
  await expect.poll(both, { timeout: 30_000 }).toEqual([false, false]);
  client.close();
});
