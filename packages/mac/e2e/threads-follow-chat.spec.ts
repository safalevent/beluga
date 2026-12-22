import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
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
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
/** The first message of a new chat, typed once its own page is open (the chat before it has a box too). */
async function firstMessage(page: Page, text: string): Promise<void> {
  const box = page.getByPlaceholder(/Your first message starts the chat|^Ask about landing/);
  await expect(box).toBeVisible();
  await box.fill(text);
  await page.keyboard.press('Enter');
}
const panel = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const shots = process.env.BELUGA_SHOTS_DIR;

/** A screenshot, and a beat on it so that the recording shows the same moment. */
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/${name}.png` });
  await page.waitForTimeout(1800);
}

async function unfold(page: Page, project: string): Promise<void> {
  const show = sidebar(page).getByRole('button', { name: `Show what's in ${project}` }).first();
  if (await show.isVisible()) await show.click();
}

test.use({ video: shots ? { mode: 'on', size: { width: 1440, height: 900 } } : 'off' });

test('threads in two projects show on their chat’s row only, and go and come back with the chat', async ({ page, demo }) => {
  test.setTimeout(180_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  const all = (): Workspace[] => client.store.getState().projects.flatMap((p) => [...p.workspaces]);
  const named = (name: string): Workspace | undefined => all().find((w) => w.name === name);
  await client.api.session.setPrefs({ agentThreads: true });
  if (shots) await client.api.session.submit('/name kay');
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await unfold(page, 'bob-api');
  await unfold(page, 'landing');

  // A plain chat, in no project: its agent starts a thread in each of two projects.
  await sidebar(page).getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  await firstMessage(page, 'start threads: pricing-page=claude@landing:keep working; session-store=claude@bob-api:pick the session store');
  await expect.poll(() => [named('pricing-page')?.thread, named('session-store')?.thread].filter(Boolean).length, { timeout: 40_000 }).toBe(2);
  const chat = all().find((w) => `ws:${w.id}` === named('pricing-page')!.thread!.parent)!;
  await client.api.workspaces.rename(chat.id, 'launch-week');
  const row = sidebar(page).getByRole('region', { name: 'Unread' }).or(sidebar(page)).locator(`[data-chat-row="ws:${chat.id}"]`).last();

  // One of them asks: the chat's row says so. Its threads sit under it, the one that needs you says so; neither project shows a row for them.
  await expect(row).toHaveAttribute('data-signal-row', 'needs', { timeout: 40_000 });
  const family = sidebar(page).getByRole('group', { name: 'Threads of launch-week' }).last();
  await expect(family.locator('[data-thread-row="thread"][data-state="needs_you"]')).toContainText('session-store');
  await expect(family.locator('[data-thread-row="thread"][data-state="running"]')).toContainText('pricing-page');
  for (const name of ['pricing-page', 'session-store']) await expect(sidebar(page).locator('[data-thread-row]').filter({ hasText: name })).toHaveCount(1);
  await expect(sidebar(page).getByRole('button', { name: 'new-hero', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  const thread = (title: string) => panel(page).locator('[data-thread-row]').filter({ has: page.getByRole('button', { name: new RegExp(`^Open ${title},`) }) });
  await expect(thread('session-store')).toHaveAttribute('data-state', 'needs_you');
  await expect(thread('pricing-page')).toHaveAttribute('data-state', 'running');
  await shot(page, '01-chat-row-needs-you');

  // The panel is the way to it; the chat's row stays the selected one.
  await thread('session-store').getByRole('button', { name: /^Open session-store/ }).click();
  await expect(page.locator('[data-started-by]')).toContainText('Started by launch-week');
  // In a thread, its chat and its threads sit on one block in the sidebar.
  await expect(sidebar(page).locator(`[data-thread-family="${chat.id}"]`).last()).toHaveAttribute('data-thread-open', 'true');
  await shot(page, '02-in-the-thread');
  await page.getByRole('button', { name: /Signed cookies/ }).click();
  await expect.poll(() => named('session-store')?.thread?.outcome?.state, { timeout: 40_000 }).toBe('done');
  await page.locator('[data-started-by]').getByRole('button', { name: 'launch-week' }).click();
  await expect(row).not.toHaveAttribute('data-signal-row', 'needs', { timeout: 20_000 });
  // Its agent is done for now, and the chat still says what it waits on: the thread that works, a click away.
  const wait = page.getByTestId('thread-wait');
  await expect(wait).toContainText('Waiting on a thread', { timeout: 40_000 });
  await expect(wait.getByRole('button', { name: 'Open thread pricing-page' })).toBeVisible();
  await expect(sidebar(page).locator(`[data-thread-family="${chat.id}"]`).last()).not.toHaveAttribute('data-thread-open', 'true');
  await shot(page, '03-chat-row-working');

  // Work of its own in a thread, and a worktree somebody made by hand in the chat's folder: that one has no row, the chat's Info has it.
  const pricing = named('pricing-page')!;
  writeFileSync(path.join(pricing.path, 'pricing.md'), '# Pricing\n');
  const hand = path.join(chat.path, '.beluga', 'scratch', 'by-hand');
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'by-hand', hand], { cwd: pricing.projectRoot });
  await client.api.workspaces.refresh();
  await expect.poll(() => all().find((w) => w.name === 'by-hand')?.inChat).toBe(chat.id);
  await expect(panel(page).locator('[data-worktree-row]').filter({ hasText: 'by-hand' })).toBeVisible();
  await expect(sidebar(page).getByText('by-hand', { exact: true })).toHaveCount(0);

  // Archive says what goes, with no question about it.
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Archive/ }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask.locator('[data-family-notice]')).toContainText('2 threads');
  await expect(ask.locator('[data-family-notice]')).toContainText('1 is working now');
  await expect(ask.getByRole('checkbox')).toHaveCount(0);
  await shot(page, '04-archive-says-what-goes');
  await ask.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => [chat.name && named('launch-week')?.archived, named('pricing-page')?.archived, named('session-store')?.archived], { timeout: 40_000 }).toEqual([true, true, true]);
  await expect.poll(() => existsSync(pricing.path) || existsSync(hand), { timeout: 40_000 }).toBe(false);
  for (const name of ['pricing-page', 'session-store', 'by-hand']) await expect(sidebar(page).getByText(name, { exact: true })).toHaveCount(0);
  await shot(page, '05-archived');

  // Restored: the threads are back with it, work and all.
  await client.api.workspaces.restore(chat.id);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => Boolean(named('pricing-page')?.archived) || Boolean(named('session-store')?.archived), { timeout: 40_000 }).toBe(false);
  expect(existsSync(path.join(pricing.path, 'pricing.md'))).toBe(true);
  await row.click();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  await expect(thread('pricing-page')).toHaveAttribute('data-state', 'stopped');
  await expect(thread('session-store')).toHaveAttribute('data-state', 'done');
  // Back under their chat, and only there.
  await expect(sidebar(page).locator('[data-thread-row]').filter({ hasText: 'pricing-page' })).toHaveCount(1);
  await shot(page, '06-restored');

  // Delete names what would be lost, and leads with the way that keeps it.
  await expect.poll(() => named('pricing-page')?.status?.changed ?? 0, { timeout: 20_000 }).toBeGreaterThan(0);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Delete/ }).click();
  await expect(ask.locator('[data-family-notice]')).toContainText(/pricing-page: \d+ uncommitted file/);
  await expect(ask.getByRole('button', { name: 'Archive Instead' })).toBeVisible();
  await shot(page, '07-delete-names-the-loss');
  await ask.getByRole('button', { name: 'Delete Anyway' }).click();
  await expect.poll(() => all().filter((w) => ['launch-week', 'pricing-page', 'session-store'].includes(w.name)).length, { timeout: 40_000 }).toBe(0);
  client.close();
});

test('a change asked in a project’s read-only chat is done by a thread, and the chat stays where it is', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  const all = (): Workspace[] => client.store.getState().projects.flatMap((p) => [...p.workspaces]);
  await client.api.session.setPrefs({ agentThreads: true });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().hover();
  await sidebar(page).getByRole('button', { name: 'New chat in bob-api', exact: true }).click();
  await composer(page).fill('add a health check');
  await page.keyboard.press('Enter');
  await expect.poll(() => all().find((w) => w.name === 'add-a-health-check')?.thread?.parent, { timeout: 40_000 }).toBeTruthy();
  const thread = all().find((w) => w.name === 'add-a-health-check')!;
  const parent = all().find((w) => `ws:${w.id}` === thread.thread!.parent)!;
  expect([parent.kind, parent.askOnly, thread.kind]).toEqual(['chat', true, 'worktree']);
  await expect(page.locator('[data-thread-start]')).toContainText('add-a-health-check');
  await expect(sidebar(page).locator(`[data-chat-row="ws:${parent.id}"]`).first()).toBeVisible();
  await expect(sidebar(page).locator(`[data-chat-row="ws:${thread.id}"]`)).toHaveCount(0);
  client.close();
});

test('deleting a project says which threads go in other projects, and takes them with their chat', async ({ page, demo }) => {
  test.setTimeout(120_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  const projects = () => client.store.getState().projects;
  const all = (): Workspace[] => projects().flatMap((p) => [...p.workspaces]);
  const named = (name: string): Workspace | undefined => all().find((w) => w.name === name);
  await client.api.session.setPrefs({ agentThreads: true });
  if (shots) await client.api.session.submit('/name kay');
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await unfold(page, 'landing');
  await unfold(page, 'bob-api');

  // A chat in landing starts a thread in bob-api, and a chat in no project starts one in landing.
  await sidebar(page).getByRole('button', { name: 'landing' }).first().hover();
  await sidebar(page).getByRole('button', { name: 'New chat in landing', exact: true }).click();
  await firstMessage(page, 'start threads: price-api=claude@bob-api:keep working');
  await expect.poll(() => named('price-api')?.pending === undefined && named('price-api')?.thread?.parent, { timeout: 40_000 }).toBeTruthy();
  const asks = named('price-api')!.thread!.parent.slice(3);
  await client.api.workspaces.rename(asks, 'pricing');
  await sidebar(page).getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  await firstMessage(page, 'start threads: hero-copy=claude@landing:write it');
  await expect.poll(() => named('hero-copy')?.thread?.outcome?.state, { timeout: 40_000 }).toBe('done');
  const outside = named('hero-copy')!.thread!.parent.slice(3);
  await client.api.workspaces.rename(outside, 'launch-week');
  const kid = named('price-api')!;
  writeFileSync(path.join(kid.path, 'price.md'), '# Price\n');
  const { id: landing, root } = projects().find((p) => p.name === 'landing')!;

  await sidebar(page).locator('[data-drag^="project:"]').filter({ has: page.getByText('landing', { exact: true }) }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete Project…' }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask.locator('[data-project-threads]').first()).toContainText('1 thread in another project');
  await expect(ask.locator('[data-project-threads]').first()).toContainText('1 is working now and will stop');
  await expect(ask.locator('[data-project-threads]').nth(1)).toContainText('that chat stays');
  await shot(page, '08-delete-project-names-the-threads');
  await ask.getByRole('button', { name: 'Delete from Beluga' }).click();
  await expect.poll(() => [projects().some((p) => p.id === landing), named('price-api')?.archived], { timeout: 60_000 }).toEqual([false, true]);
  await expect.poll(() => existsSync(kid.path), { timeout: 20_000 }).toBe(false);

  // The chat outside the project stays, and its panel lists no thread that is not there.
  await sidebar(page).locator(`[data-chat-row="ws:${outside}"]`).last().click();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  await expect(panel(page).locator('[data-thread-row]')).toHaveCount(0);

  // Added again, the chat brings its thread back with its work.
  await client.api.workspaces.addProject(root);
  await expect.poll(() => named('pricing')?.archived, { timeout: 30_000 }).toBe(true);
  await client.api.workspaces.restore(asks);
  await expect.poll(() => Boolean(named('price-api')?.archived), { timeout: 40_000 }).toBe(false);
  expect(existsSync(path.join(kid.path, 'price.md'))).toBe(true);
  client.close();
});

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
