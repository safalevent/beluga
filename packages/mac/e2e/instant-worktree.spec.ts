import { expect, test, type Page } from './fixtures.js';

/**
 * A new worktree answers the click at once (BLG-942): its row and its page (your message in its chat) show before
 * Beluga's daemon has even heard of it, however busy it is. Here the daemon's part is held back,
 * as a busy one would hold it, and the window still answers; let go, the worktree takes over.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** Calls of these methods wait until `release()`, as a busy daemon would make them wait. */
async function holdBack(page: Page, methods: readonly string[]): Promise<{ held: () => number; release: () => void }> {
  const waiting: Array<() => void> = [];
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const frame = typeof message === 'string' && message.startsWith('{') ? (JSON.parse(message) as { t?: string; method?: string }) : undefined;
      if (frame?.t === 'call' && frame.method && methods.includes(frame.method)) waiting.push(() => server.send(message));
      else server.send(message);
    });
  });
  return { held: () => waiting.length, release: () => waiting.splice(0).forEach((go) => go()) };
}

async function openHome(page: Page): Promise<void> {
  await page.goto('/');
  await sidebar(page).getByText('bob-api', { exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'bob-api' })).toBeVisible();
}

test('you can write to a pull request’s worktree while it is being made, and its agent gets it once it is', async ({ page }) => {
  const daemon = await holdBack(page, ['issues.openPull', 'session.submit']);
  await openHome(page);
  const row = page.locator('main').getByRole('region', { name: 'Pull Requests' }).locator('[data-pull="49"]');
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await row.getByRole('button', { name: 'Open #49 in a worktree' }).click();

  // Its page has the message box from the start, focused: no waiting for git.
  await expect(page.getByText('Making pr-49…')).toBeVisible();
  const box = page.locator('main textarea:not(.xterm-helper-textarea)');
  await expect(box).toBeFocused();
  await page.waitForTimeout(150);
  await page.screenshot({ path: '../../.beluga/scratch/making-pr-49-with-box.png' });
  await box.fill('Review this pull request');
  await box.press('Enter');
  await expect.poll(daemon.held).toBe(2);

  daemon.release();
  const main = page.locator('main');
  await expect(main.locator('[data-mine="true"]').getByText('Review this pull request')).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: '../../.beluga/scratch/pr-49-card-making.png' });
  await expect(page.getByText(/Pull request #49 “Read-only API keys”, checked out on feat\/read-only-keys/)).toBeVisible({ timeout: 15_000 });
  // Said once, and its agent answers it there.
  await expect(main.locator('[data-mine="true"]').getByText('Review this pull request')).toHaveCount(1);
  await expect(main.getByRole('button', { name: 'Show Steps' }).first()).toBeVisible({ timeout: 15_000 });
  // Its card's first step made the worktree; its agent's work followed on the same card.
  await expect(main.locator('[data-turn]')).toHaveCount(1);
  await main.getByRole('button', { name: 'Show Steps' }).first().click();
  await main.getByRole('button', { name: /earlier steps/ }).first().click();
  await expect(main.getByText('Made the worktree pr-49')).toBeVisible();
  await page.screenshot({ path: '../../.beluga/scratch/pr-49-after-made.png' });
});
