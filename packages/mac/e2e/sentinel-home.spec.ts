import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { inPod } from './helpers.js';

/**
 * The pod's page: the whales and the dashboards; Find; the pod chat (⌘K); a tile that takes another shape by its corner, and is moved; and, with every
 * sentinel gone, the first meeting. Screenshots in light and dark go to
 * .beluga/scratch/home-*.png.
 */

const shots = path.join(import.meta.dirname, '..', '..', '..', '.beluga', 'scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page: Page) => page.locator('main');

async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout((await page.locator('.recharts-surface').count()) ? 1600 : 150);
    await page.screenshot({ path: path.join(shots, `home-${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function openSentinel(page: Page): Promise<void> {
  await page.goto('/');
  await place(page).click();
  // It opens on the dashboards; the list is the other view.
  await show(page, 'Whales');
  await expect(main(page).locator('[data-sentinel]').first()).toBeVisible({ timeout: 20_000 });
}

/** Sentinel's place in the bar of the sidebar's bottom card. */
const place = (page: Page) => sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Pod/ });
/** The page's tabs: the dashboards, or the sentinels. */
const show = (page: Page, what: 'Whales' | 'Dashboards') => main(page).getByRole('tablist', { name: 'Show', exact: true }).getByRole('tab', { name: what }).click();
/** ⌘K › Go to Sentinel Chat: the chat about all of them. */
async function ask(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('Go to Pod Chat');
  await page.keyboard.press('Enter');
  await expect(main(page).getByTestId('sentinel-pod-chat')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('it opens on the dashboard you looked at last; what needs you is in the sidebar, answered there', async ({ page }) => {
  await page.goto('/');
  await place(page).click();
  const dashboard = main(page).getByRole('region', { name: 'Dashboard' });
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Overview' })).toBeVisible({ timeout: 20_000 });
  await expect(sidebar(page).getByRole('list', { name: 'Needs you' }).getByRole('button', { name: 'Merge', exact: true })).toBeVisible();
  await expect(main(page).getByRole('complementary')).toHaveCount(0);
  await sidebar(page).locator('[data-dashboard-row]').filter({ hasText: 'Revenue' }).click();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Revenue' })).toBeVisible();
  await sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Chats/ }).click();
  await place(page).click();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Revenue' })).toBeVisible();
  // After a restart too.
  await page.goto('/');
  await sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Chats/ }).click();
  await place(page).click();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Revenue' })).toBeVisible();
  // Tabs, from the keyboard too: the arrows go between them.
  const tab = (name: string) => main(page).getByRole('tablist', { name: 'Show', exact: true }).getByRole('tab', { name });
  await tab('Dashboards').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab('Whales')).toBeFocused();
  await expect(main(page).getByRole('region', { name: 'Watching' })).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Revenue' })).toBeVisible();
  // The whale in a widget opens its chat; the sidebar's All Whales, the list.
  await dashboard.getByRole('button', { name: /^From .+, Stripe revenue/ }).first().click();
  await expect(main(page).getByRole('textbox', { name: 'Name', exact: true })).not.toHaveValue('');
  await expect(main(page).getByRole('textbox', { name: 'What it does' })).toHaveValue('Stripe revenue');
  await sidebar(page).locator('[data-all-sentinels]').click();
  await expect(main(page).getByRole('region', { name: 'Watching' })).toBeVisible();
  // The day's strip: a mark opens its run.
  await main(page).getByRole('region', { name: /^The last 24 hours/ }).getByRole('button', { name: /^Stripe revenue · .* · Done/ }).last().click();
  await expect(main(page).locator('[data-run-page]')).toBeVisible();
});

test('two views: Sentinels has every one, who waits for you first; Dashboards has only tiles', async ({ page }) => {
  await openSentinel(page);
  const needs = main(page).getByRole('list', { name: 'Needs you' });
  await expect(needs.locator('[data-need="merge"]').getByRole('button', { name: 'Merge', exact: true })).toBeVisible();
  await expect(needs.locator('[data-need="failing"]')).toHaveCount(1);
  const watching = main(page).getByRole('region', { name: 'Watching' });
  await expect(watching.locator('[data-sentinel]')).toHaveCount(11);
  await expect(main(page).locator('[data-tile]')).toHaveCount(0);
  // In no factory, nothing here says there are any.
  await expect(main(page)).not.toContainText(/factor(y|ies)/i);
  await expect(main(page).getByRole('switch', { name: /^Keep them going/ })).toHaveCount(0);
  await expect(inPod(page, 'Morning brief')).toContainText('3 commits landed');
  // One with a question has it there, with its answers.
  await expect(inPod(page, 'Stripe revenue').getByRole('button', { name: 'Show Me Who' })).toBeVisible();
  await shoot(page, 'page');
  await show(page, 'Dashboards');
  const dashboard = main(page).getByRole('region', { name: 'Dashboard' });
  await expect(dashboard.locator('[data-tile]').first()).toBeVisible();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Overview' })).toBeVisible();
  await expect(main(page).locator('[data-sentinel]')).toHaveCount(0);
  // Its row in the sidebar opens another one.
  await sidebar(page).locator('[data-dashboard-row]').filter({ hasText: 'Ops' }).click();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Ops' })).toBeVisible();
  await shoot(page, 'dashboards');
  await sidebar(page).locator('[data-dashboard-row]').filter({ hasText: 'Overview' }).click();
  await show(page, 'Whales');
  await expect(watching).toBeVisible();
});

test('Find filters by what you call it, its job, and a project it works in', async ({ page }) => {
  await openSentinel(page);
  const watching = main(page).getByRole('region', { name: 'Watching' });
  const find = main(page).getByRole('textbox', { name: 'Find a whale' });
  await find.fill('brief');
  await expect(watching.locator('[data-sentinel]')).toHaveCount(1);
  await find.fill('landing');
  await expect(watching.locator('[data-sentinel]')).toHaveCount(3);
});

test('a new chat with everyone: a few things to ask, and a tap sends one', async ({ page }) => {
  await openSentinel(page);
  const chat = main(page).getByTestId('sentinel-pod-chat');
  await ask(page);
  await expect(chat).toContainText('What did my whales find this week?');
  await chat.getByRole('button', { name: 'New Chat' }).click();
  const starts = chat.getByTestId('sentinel-starts');
  await expect(starts.getByRole('group', { name: 'Things to ask' }).getByRole('button')).toHaveCount(4);
  await shoot(page, 'everyone');
  await starts.getByRole('button', { name: 'What needs me first?' }).click();
  await expect(chat).toContainText('What needs me first right now');
  await expect(starts).toHaveCount(0);
  // All of them swim under it; one you click has you in its own chat. (They never hold still, so no real click here.)
  await chat.getByRole('group', { name: 'Your whales' }).getByRole('button', { name: /: Morning brief/ }).dispatchEvent('click');
  await expect(main(page).getByRole('textbox', { name: 'What it does' })).toHaveValue('Morning brief');
});

test('a tile takes another shape by dragging its corner', async ({ page }) => {
  await openSentinel(page);
  await show(page, 'Dashboards');
  const glance = main(page).getByRole('region', { name: 'Dashboard' });
  const tile = glance.locator('[data-tile][data-kind="number"]').first();
  await expect(tile).toHaveAttribute('data-w', '1');
  await tile.hover();
  const corner = tile.getByRole('separator');
  const box = (await corner.boundingBox())!;
  const tileBox = (await tile.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + tileBox.width * 1.1, box.y + 4, { steps: 6 });
  await expect(tile).toHaveAttribute('data-sizing', '');
  // Like a widget: it takes the size as you drag, and the tiles around make room.
  await expect(tile).toHaveAttribute('data-w', '2');
  await page.screenshot({ path: path.join(shots, 'home-resizing.png') });
  await page.mouse.up();
  await expect(tile).toHaveAttribute('data-w', '2');
  // Bigger still, a number shows how it got here.
  await tile.hover();
  const again = (await tile.getByRole('separator').boundingBox())!;
  await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2);
  await page.mouse.down();
  await page.mouse.move(again.x + tileBox.width * 1.2, again.y + 4, { steps: 6 });
  await page.mouse.up();
  await expect(tile).toHaveAttribute('data-w', '3');
  // Its history is the water it stands in, whatever its shape.
  await expect(tile.locator('[data-room] svg path').first()).toBeAttached();
  // A long value ("TRY 8,226") shows whole: it shrinks to its room, never cut off.
  const clipped = await tile.locator('[data-value]').evaluate(async (el) => {
    (el as HTMLElement).style.setProperty('--chars', '9');
    el.firstChild!.textContent = 'TRY 8,226';
    await new Promise((r) => setTimeout(r, 400));
    return el.getBoundingClientRect().right - el.parentElement!.parentElement!.getBoundingClientRect().right;
  });
  expect(clipped).toBeLessThanOrEqual(0);
  await shoot(page, 'resized');
});

test('a tile is moved by dragging it; Escape puts it back', async ({ page }) => {
  await openSentinel(page);
  await show(page, 'Dashboards');
  const glance = main(page).getByRole('region', { name: 'Dashboard' });
  const tiles = glance.locator('[data-tile][data-kind="number"]');
  const first = (await tiles.nth(0).getAttribute('data-tile'))!;
  const second = (await tiles.nth(1).getAttribute('data-tile'))!;
  const tile = (id: string) => glance.locator(`[data-tile="${id}"]`);
  // Where a tile sits on the board's grid (its column and row, from 1).
  const spot = (id: string) => tile(id).evaluate((el) => `${getComputedStyle(el).gridColumnStart}:${getComputedStyle(el).gridRowStart}`);
  const from = await spot(first);
  const there = await spot(second);
  await tile(first).scrollIntoViewIfNeeded();
  const a = (await tile(first).boundingBox())!;
  const b = (await tile(second).boundingBox())!;
  // Held where it grabbed it, its corner over the second's corner. Escape: nothing moves.
  await page.mouse.move(a.x + a.width / 2, a.y + a.height - 14);
  await page.mouse.down();
  await page.mouse.move(b.x + a.width / 2, b.y + a.height - 14, { steps: 8 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => spot(first)).toBe(from);
  await expect.poll(() => spot(second)).toBe(there);
  // Dropped on the second's spot, it takes that spot, and the second makes room somewhere else.
  await page.mouse.move(a.x + a.width / 2, a.y + a.height - 14);
  await page.mouse.down();
  await page.mouse.move(b.x + a.width / 2, b.y + a.height - 14, { steps: 8 });
  await page.screenshot({ path: path.join(shots, 'home-moving.png') });
  await page.mouse.up();
  await expect.poll(() => spot(first)).toBe(there);
  await expect.poll(() => spot(second)).not.toBe(there);
  // It stays there: the board saved it.
  await openSentinel(page);
  await show(page, 'Dashboards');
  await expect.poll(() => spot(first)).toBe(there);
});

test('a tile shows who fills it, and a click on the whale opens that one', async ({ page }) => {
  await openSentinel(page);
  await show(page, 'Dashboards');
  const glance = main(page).getByRole('region', { name: 'Dashboard' });
  await glance.locator('[data-tile][data-kind="number"]').filter({ hasText: 'Revenue' }).first().getByRole('button', { name: /^From / }).click();
  await expect(main(page).getByRole('textbox', { name: 'What it does' })).toHaveValue('Stripe revenue');
});

test('nobody yet: the first one is there, and takes what you say', async ({ page }) => {
  await openSentinel(page);
  const all = main(page).locator('[data-sentinel]');
  // Delete every sentinel, one by one, from its menu.
  for (let left = await all.count(); left > 0; left = await all.count()) {
    await all.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete…' }).click();
    await page.getByRole('button', { name: 'Delete Whale' }).click();
    await expect(all).toHaveCount(left - 1, { timeout: 10_000 });
  }
  const first = main(page).getByTestId('sentinel-first');
  await expect(first).toContainText('What can I do for you?');
  await shoot(page, 'first');
  // Suggest some for me: your agent looks first, in the middle of the page, with the way back to it.
  await first.getByRole('button', { name: 'Suggest some for me' }).click();
  const chat = main(page).getByTestId('sentinel-pod-chat');
  await expect(chat).toContainText('suggest three helpers');
  await page.getByTitle('All Whales').click();
  await expect(first.getByRole('button', { name: 'Back to your conversation' })).toBeVisible();
  // A first job: it is made, and answers in its own chat.
  await first.getByRole('button', { name: 'Reads me the morning' }).click();
  await first.getByRole('button', { name: 'Send' }).click();
  await expect(main(page).getByText(/^Got it\./)).toBeVisible({ timeout: 30_000 });
  await expect(main(page).getByTestId('sentinel-asleep')).toBeVisible();
});
