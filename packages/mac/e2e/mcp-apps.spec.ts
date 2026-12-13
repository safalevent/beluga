import { MAX_LIVE_APPS } from '../src/chat/mcp-app/live-apps.js';
import { expect, test, type Page } from './fixtures.js';
import { type AppResult, appStep, chatWithApps, startAppHost } from './mcp-apps-fixture.js';

/**
 * A chat with 30 MCP Apps, in two turns of 15 steps: 0–12 and 27–29 have data for their app, 14–25
 * tell the host to close it, and 13 and 26 have their text alone.
 */
const resultOf = (i: number): AppResult => (i === 13 || i === 26 ? 'text' : i > 13 && i < 26 ? 'close' : i % 2 ? 'structured' : 'meta');
const CLOSED = Array.from({ length: 12 }, (_, i) => `app-${14 + i}`);
const turnsWith = (last: AppResult) => [0, 15].map((from) => Array.from({ length: 15 }, (_, i) => appStep(from + i, from + i === 29 ? last : resultOf(from + i))));

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const app = (page: Page, i: number) => page.locator(`[data-app-step="app-${i}"]`);
const frames = (page: Page) => page.locator('[data-app-step] iframe');

let host: Awaited<ReturnType<typeof startAppHost>>;
test.beforeAll(async () => {
  host = await startAppHost();
});
test.afterAll(() => host.close());

/** The app is live, has its result and is as tall as it asked (240 px and its border): the chat is still again. */
async function drawn(page: Page, i: number, words: string): Promise<void> {
  await expect(app(page, i).frameLocator('iframe').getByText(words)).toBeVisible();
  await expect.poll(() => heightOf(page, i)).toBe(242);
}
const heightOf = async (page: Page, i: number): Promise<number> => (await app(page, i).boundingBox())!.height;

/** Opens the chat. → the steps whose app was asked for, how a step changes, and the most frames there ever were at once. */
async function openChat(page: Page, last: AppResult = 'structured') {
  const { asked, change } = await chatWithApps(page, 'new-hero', turnsWith(last), host.url);
  await page.addInitScript(() => {
    const w = window as unknown as { mostFrames: number };
    w.mostFrames = 0;
    new MutationObserver(() => (w.mostFrames = Math.max(w.mostFrames, document.querySelectorAll('iframe').length))).observe(document, { childList: true, subtree: true });
  });
  await page.goto('/');
  const row = sidebar(page).getByRole('button', { name: 'new-hero', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'landing' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  for (const i of [27, 28, 29]) await drawn(page, i, i === 29 && last === 'running' ? 'waiting' : `depth ${i}`);
  return { asked, change, mostFrames: () => page.evaluate(() => (window as unknown as { mostFrames: number }).mostFrames) };
}

/** Leaves the newest message as you would: until then, the chat goes back to it. */
async function leaveBottom(page: Page): Promise<void> {
  await page.getByText('I looked at 15 queues.').last().hover();
  // A gesture is many small moves: the chat counts the first as yours only once it has seen its wheel event.
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -40);
  await expect(page.getByRole('button', { name: 'Latest' })).toBeVisible();
}

const scrollTo = (page: Page, i: number) => app(page, i).evaluate((el) => el.scrollIntoView({ block: 'center' }));

test('opening a chat with 30 apps opens only those on the screen; scrolling opens the others, a few at a time', async ({ page }) => {
  const { asked, mostFrames } = await openChat(page);
  expect(new Set(asked).size).toBeLessThanOrEqual(MAX_LIVE_APPS);

  // One with its text alone waits for your click.
  await leaveBottom(page);
  await expect(app(page, 26).locator('iframe')).toHaveCount(0);
  await expect(app(page, 26)).toContainText('run_code');
  await app(page, 26).getByRole('button', { name: 'Show app' }).click();
  await drawn(page, 26, 'depth unknown');

  // So does one whose result says to close it: a line, on the screen or not.
  await scrollTo(page, 20);
  expect(await heightOf(page, 20)).toBeLessThan(60);
  await scrollTo(page, 16);
  for (const i of [12, 8, 4, 0]) {
    await scrollTo(page, i);
    await drawn(page, i, `depth ${i}`);
  }
  expect(asked.filter((id) => CLOSED.includes(id))).toEqual([]);

  // One that gave its place away keeps its height.
  await expect(app(page, 12).locator('iframe')).toHaveCount(0);
  expect(await heightOf(page, 12)).toBe(242);

  await scrollTo(page, 20);
  await app(page, 20).getByRole('button', { name: 'Show app' }).click();
  await drawn(page, 20, 'depth unknown');
  expect(await mostFrames()).toBeLessThanOrEqual(MAX_LIVE_APPS);
});

test('an app open while its tool runs goes when the result says to close it, and its place stays', async ({ page }) => {
  const { change } = await openChat(page, 'running');
  change(appStep(29, 'close'));
  await expect(app(page, 29).getByRole('button', { name: 'Show app' })).toBeVisible();
  await expect(app(page, 29).locator('iframe')).toHaveCount(0);
  expect(await heightOf(page, 29)).toBe(242);
  await app(page, 29).getByRole('button', { name: 'Show app' }).click();
  await drawn(page, 29, 'depth unknown');
});

test('an app that opens over what you read does not move it', async ({ page }) => {
  await openChat(page);
  await leaveBottom(page);
  // The last line of app 7 shows over app 8: it opens, and grows over the edge.
  const before = await app(page, 8).evaluate((el) => {
    const chat = el.closest('[data-index]')!.parentElement!.parentElement!;
    chat.scrollTop += el.getBoundingClientRect().top - chat.getBoundingClientRect().top - 40;
    return el.getBoundingClientRect().top;
  });
  expect(await heightOf(page, 7)).toBeLessThan(200);
  await drawn(page, 7, 'depth 7');
  await expect.poll(async () => Math.abs((await app(page, 8).boundingBox())!.y - before)).toBeLessThanOrEqual(1);
});

test('an app whose top is out of sight comes back from full screen where it was', async ({ page }) => {
  await openChat(page);
  await leaveBottom(page);
  await scrollTo(page, 8);
  await drawn(page, 8, 'depth 8');
  const before = await app(page, 8).evaluate((el) => {
    const chat = el.closest('[data-index]')!.parentElement!.parentElement!;
    chat.scrollTop += el.getBoundingClientRect().top - chat.getBoundingClientRect().top + 40;
    return el.getBoundingClientRect().top;
  });
  await app(page, 8).frameLocator('iframe').getByRole('button', { name: 'Full Screen' }).click();
  await page.getByRole('button', { name: 'Exit Full Screen' }).click();
  // The chat's list follows the app's height within the frame: its place, not its height, says it is done.
  await expect.poll(async () => Math.abs((await app(page, 8).boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  expect(await heightOf(page, 8)).toBe(242);
});

test('an app you type in or draw full screen keeps what it holds', async ({ page }) => {
  await openChat(page);
  const note = app(page, 29).frameLocator('iframe').getByLabel('Note');
  await note.fill('ask about the backlog');

  await app(page, 29).frameLocator('iframe').getByRole('button', { name: 'Full Screen' }).click();
  await page.getByRole('button', { name: 'Exit Full Screen' }).click();
  await expect(note).toHaveValue('ask about the backlog');

  // The focus in it, it stays while the ones beside it give their place away.
  await leaveBottom(page);
  await note.focus();
  for (const i of [12, 4]) await scrollTo(page, i);
  for (const i of [27, 28]) await expect(app(page, i).locator('iframe')).toHaveCount(0);
  await expect(frames(page)).toHaveCount(MAX_LIVE_APPS);
  await expect(note).toHaveValue('ask about the backlog');
});
