import { expect, test, type Page } from './fixtures.js';

/**
 * A chat that started a task hears how its run went as Beluga's notice (BLG-1258), against the
 * demo's task-run scene (BELUGA_DEMO_SCENE=task-run, core/board/launch.ts): one notice saved the
 * old way, as your message, and one sent now. Both are Beluga's line, with the task, the outcome
 * and the worktree, and neither shows your name as its author.
 */

test.skip(process.env.BELUGA_DEMO_SCENE !== 'task-run', 'needs BELUGA_DEMO_SCENE=task-run');

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

test('task-run notices are Beluga’s, with the task, the outcome and its worktree', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const chat = sidebar(page).getByRole('button', { name: 'How do deploys work?' });
  if (!(await chat.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await chat.click();

  const done = page.locator('[data-task-run="done"]');
  const failed = page.locator('[data-task-run="failed"]');
  await expect(done).toBeVisible({ timeout: 60_000 });
  await expect(failed).toBeVisible();
  for (const notice of [done, failed]) {
    await expect(notice).toContainText('sent by Beluga');
    await expect(notice).toContainText('Add auth to the payment routes');
    await expect(notice.getByRole('button', { name: 'Open Worktree' })).toBeVisible();
  }
  await expect(done).toContainText('finished its run');
  await expect(failed).toContainText('ended with an error');
  // The old one isn't drawn as your message any more.
  const key = await done.getAttribute('data-task-key');
  await expect(page.locator('main').getByText(`${key} ended with an error`, { exact: true })).toHaveCount(0);
  // Claude's turn that answers the notice says Beluga asked, not you.
  const answer = page.locator(`[data-answering="${key}"]`);
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(answer).toHaveText(`replying to Beluga about ${key}`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/task-run-notices.png` });
});
