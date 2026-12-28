import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Workspace } from '../../../src/workspaces/types.js';
import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';

/**
 * A chat's threads are the chat's: they work in any project with no row of their own in the sidebar,
 * the chat's row tells what they need, and they're archived, restored and deleted with it.
 * Screenshots go to $BELUGA_SHOTS_DIR when it's set.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
/** The first message of a new chat, typed once its own page is open (the chat before it has a box too). */
async function firstMessage(page: Page, text: string): Promise<void> {
  const box = page.getByPlaceholder(/Your first message starts the chat|^Ask about landing/);
  await expect(box).toBeVisible();
  await box.fill(text);
  await page.keyboard.press('Enter');
}
const shots = process.env.BELUGA_SHOTS_DIR;

/** A screenshot, and a beat on it so that the recording shows the same moment. */
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/${name}.png` });
  await page.waitForTimeout(1800);
}

test.use({ video: shots ? { mode: 'on', size: { width: 1440, height: 900 } } : 'off' });

test('a delete waits for what its threads would lose: no answer is named, and so is an archived thread’s work', async ({ page, demo }) => {
  test.setTimeout(180_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  const all = (): Workspace[] => client.store.getState().projects.flatMap((p) => [...p.workspaces]);
  const named = (name: string): Workspace | undefined => all().find((w) => w.name === name);
  await client.api.session.setPrefs({ agentThreads: true });
  if (shots) await client.api.session.submit('/name kay');
  let mute = true;
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (!(mute && String(m).includes('workspaces.deleteLoss'))) server.send(m);
    });
  });
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  await firstMessage(page, 'start threads: footer=claude@landing:write it');
  await expect.poll(() => named('footer')?.thread?.outcome?.state, { timeout: 40_000 }).toBe('done');
  const kid = named('footer')!;
  const chat = all().find((w) => `ws:${w.id}` === kid.thread!.parent)!;
  await client.api.workspaces.rename(chat.id, 'footer-week');
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd: kid.path, encoding: 'utf8' });
  writeFileSync(path.join(kid.path, 'footer.md'), '# Footer\n');
  git('add', '.');
  git('commit', '-qm', 'only here');

  // Delete pressed while the check never answers: it asks again, and names the thread.
  await sidebar(page).locator(`[data-chat-row="ws:${chat.id}"]`).last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Delete/ }).click();
  const ask = page.getByRole('alertdialog');
  await ask.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(ask.locator('[data-family-notice]')).toContainText('footer: Beluga could not check it', { timeout: 20_000 });
  await expect(ask.getByRole('button', { name: 'Delete Anyway' })).toBeVisible();
  await shot(page, '09-delete-could-not-check');
  expect(named('footer')).toBeDefined();
  await ask.getByRole('button', { name: 'Cancel' }).click();

  // Archived with uncommitted work: deleting it from Overview names that work first.
  mute = false;
  writeFileSync(path.join(kid.path, 'draft.md'), 'draft\n');
  await client.api.workspaces.archive(chat.id, false, { quiet: true });
  await expect.poll(() => named('footer')?.archived, { timeout: 40_000 }).toBe(true);
  await sidebar(page).getByRole('button', { name: 'Overview' }).click();
  await page.getByRole('tab', { name: /^Archived, / }).click();
  await page.getByRole('listitem', { name: /^footer-week,/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Delete Permanently/ }).click();
  await expect(ask.locator('[data-family-notice]')).toContainText(/footer: 1 uncommitted file, 1 commit pushed nowhere/, { timeout: 20_000 });
  await ask.getByRole('button', { name: 'Delete Anyway' }).click();
  await expect.poll(() => Boolean(named('footer') ?? named('footer-week')), { timeout: 40_000 }).toBe(false);
  client.close();
});
