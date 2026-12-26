import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';
import { machineTag, showChats } from './helpers.js';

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
    await expect(page.getByRole('main').getByText(/Working in bob-api · branch /)).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 45_000 });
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

test('when the project isn’t clear, Beluga asks where, and your pick gives it a worktree there', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Fix the typo in the README');
  const id = await chatOf(client, 'Fix the typo in the README');
  await sidebar(page).getByRole('button', { name: 'Fix the typo in the README', exact: true }).first().click();
  await expect(page.getByText('Where do you want to work on this?')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('alertdialog', { name: 'Beluga asks' }).getByRole('button', { name: /^New project/ })).toBeVisible();
  await shot(page, '02-where-card');
  await page.getByRole('alertdialog', { name: 'Beluga asks' }).getByRole('button', { name: /^bob-api/ }).click();
  await expect(page.getByRole('main').getByText(/Working in bob-api · branch /)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => client.store.getState().projects.find((p) => p.name === 'bob-api')?.workspaces.some((w) => w.chat === id), { timeout: 15_000 }).toBe(true);
  client.close();
});

test('Work in a Project… in a chat’s ⋯ gives it a worktree by hand: the project, the task, the branch', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'What is in landing?');
  const id = await chatOf(client, 'What is in landing?');
  await sidebar(page).getByRole('button', { name: 'What is in landing?', exact: true }).first().click();
  await page.getByRole('main').locator('header').getByRole('button', { name: 'More for this workspace' }).click();
  await page.getByRole('menuitem', { name: /Work in a Project…/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Work in a Project' });
  await expect(sheet.getByLabel('Project')).toBeVisible();
  await shot(page, '03-work-in-a-project-sheet');
  await sheet.getByLabel('Task').fill('Add a footer');
  await sheet.getByRole('button', { name: 'Start' }).click();
  await expect.poll(() => client.store.getState().projects.flatMap((p) => p.workspaces).some((w) => w.chat === id), { timeout: 30_000 }).toBe(true);
  await shot(page, '04-after-work-in-a-project');
  client.close();
});

test('Info lists the chat’s worktrees: project, branch, state and next step (light and dark)', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Fix the typo in the README of bob-api');
  const id = await chatOf(client, 'Fix the typo in the README of bob-api');
  await sidebar(page).getByRole('button', { name: 'Fix the typo in the README of bob-api', exact: true }).first().click();
  await expect.poll(() => client.store.getState().projects.flatMap((p) => p.workspaces).some((w) => w.chat === id), { timeout: 30_000 }).toBe(true);
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  const row = page.locator('[data-worktree-row]').first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row).toContainText('bob-api ·');
  await shot(page, '05-info-worktrees-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, '05-info-worktrees-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  client.close();
});

test('a chat with worktrees in two projects: Changes and Files show the one you pick, and a commit says which it is for', async ({ page, demo }) => {
  test.setTimeout(120_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Compare the two services');
  const id = await chatOf(client, 'Compare the two services');
  const worktrees = () => client.store.getState().projects.flatMap((p) => p.workspaces.filter((w) => w.chat === id && !w.archived).map((w) => ({ project: p.name, id: w.id, path: w.path })));
  for (const [i, project] of ['bob-api', 'landing'].entries()) {
    await client.api.workspaces.continueInWorktree(id, { project, task: 'Say hello', name: `hello-${project}` });
    await expect.poll(() => worktrees().length, { timeout: 30_000 }).toBe(i + 1);
  }
  const first = worktrees().find((w) => w.project === 'bob-api')!;
  const second = worktrees().find((w) => w.project === 'landing')!;
  writeFileSync(join(second.path, 'only-in-landing.txt'), 'hello\n');
  writeFileSync(join(second.path, 'README.md'), 'Changed in landing only\n');
  await sidebar(page).getByRole('button', { name: 'Compare the two services', exact: true }).first().click();
  const picker = page.getByRole('radiogroup', { name: 'Worktree', exact: true });
  await page.getByRole('tab', { name: /^Files/ }).click();
  await expect(picker.getByRole('radio', { name: /^bob-api/ })).toBeChecked();
  await expect(page.getByText('only-in-landing.txt')).toHaveCount(0);
  await picker.getByRole('radio', { name: /^landing/ }).click();
  await expect(page.getByText('only-in-landing.txt').first()).toBeVisible();
  await shot(page, '06-two-worktrees-files');
  // The header has one button for both worktrees: its menu has a row for each, with its steps and its changes.
  const header = page.locator('main header').first();
  await expect(header.locator('[data-several]')).toHaveCount(1);
  await header.locator('[data-branch-more]').click();
  await expect(page.getByRole('menuitem', { name: /^bob-api/ })).toBeVisible();
  await page.getByRole('menuitem', { name: /^landing/ }).click();
  await shot(page, '06b-two-worktrees-menu');
  await page.getByRole('menuitem', { name: 'Show Changes' }).click();
  await expect(page.getByRole('option', { name: /only-in-landing\.txt/ })).toBeVisible({ timeout: 15_000 });
  await shot(page, '07-two-worktrees-changes');
  await page.getByRole('button', { name: 'Commit', exact: true }).last().click();
  await expect(page.getByText('Commit all changes in landing?')).toBeVisible();
  await shot(page, '08-commit-says-which');
  await page.keyboard.press('Escape');
  // In full, the diff is that worktree's too.
  await page.getByRole('option', { name: /README\.md/ }).dblclick();
  await expect(page.getByRole('button', { name: 'Back to Chat' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'README.md' }).getByText('Changed in landing only')).toBeVisible();
  await shot(page, '09-diff-in-full');
  await page.keyboard.press('Escape');
  // Narrow: still the one button, and the chat keeps its title.
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(header.locator('[data-several]')).toBeVisible();
  await expect(header.getByText('Compare the two services')).toBeVisible();
  await shot(page, '10-narrow');
  // On another computer's page it is the same: opening its worktree opens the chat with that worktree picked.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate((view) => (window as unknown as { __belugaGo: (v: unknown) => void }).__belugaGo(view), { kind: 'machine', machine: 'de30a1c0ffee0002', view: { kind: 'workspace', id: first.id, tab: 'chat' } });
  await expect(machineTag(page, 'build-box')).toBeVisible({ timeout: 20_000 });
  await expect(picker.getByRole('radio', { name: /^bob-api/ })).toBeChecked();
  await picker.getByRole('radio', { name: /^landing/ }).click();
  await expect(page.getByRole('option', { name: /README\.md/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Commit', exact: true }).last().click();
  await expect(page.getByText('Commit all changes in landing?')).toBeVisible();
  await shot(page, '11-another-computer');
  client.close();
});
