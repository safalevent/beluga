import { expect, test, type Page } from './fixtures.js';

/**
 * GitHub issues (docs/tasks-and-plans.md): the demo's pretend GitHub (acme/bob-api) in Issues, an
 * issue's page, Investigate (a task, a worktree, Claude's report) then Fix It in the same worktree,
 * Make a Task, and the task linking back to its issue.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page: Page) => page.locator('main');

async function openIssues(page: Page): Promise<void> {
  await page.goto('/');
  // Issues lives under Work (BLG-197).
  await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
  await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Issues' }).click();
  if (!(await page.getByRole('button', { name: 'Project: bob-api' }).isVisible())) {
    await page.getByRole('button', { name: /^Project: / }).click();
    await page.getByRole('menuitem', { name: /bob-api/ }).click();
  }
  await expect(page.getByRole('button', { name: 'Project: bob-api' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('Investigate: a task and a worktree, Claude’s report, then Fix It in the same worktree', async ({ page }) => {
  await openIssues(page);
  await main(page).locator('[data-issue="48"]').click();
  await expect(main(page).getByRole('heading', { name: 'Login returns 500 when the email has a plus sign' })).toBeVisible();
  await expect(main(page).getByText('Same here with')).toBeVisible();
  // Hand it to Claude the way a project's home starts work: Investigate (the first way), a word for Claude, Return.
  await expect(main(page).getByText('What should your agent do?')).toBeVisible();
  await expect(main(page).getByRole('tab', { name: 'Investigate' })).toHaveAttribute('aria-selected', 'true');
  const note = main(page).getByRole('textbox', { name: /Anything the agent should know/ });
  await note.fill('It only fails for addresses with a plus');
  await note.press('Enter');
  // A task for it, and Claude's report once it's done (what happens, why) with Fix It.
  const status = main(page).getByTestId('issue-status');
  await expect(status).toContainText('The agent investigated', { timeout: 30_000 });
  await expect(status).toContainText('decodes the email a second time');
  const task = page.getByRole('complementary', { name: 'Properties' }).getByRole('button', { name: /BOB-\d+/ });
  await expect(task).toBeVisible();
  const key = /BOB-\d+/.exec((await task.textContent()) ?? '')![0];
  // The worktree is the task's, and stays where it was when you fix it.
  const where = (await status.locator('[class*="mono"]').textContent())!.trim();
  expect(where).toMatch(/^bob-\d+-login-returns-500/);
  await status.getByRole('button', { name: 'Fix It' }).click();
  await expect(status).toContainText(/The agent is fixing it|The agent stopped before a pull request/, { timeout: 30_000 });
  await expect(status).toContainText(where);
  // The task links back to its issue, with what Claude found in its brief.
  await status.getByRole('button', { name: `Open ${key}` }).click();
  const props = page.getByRole('complementary', { name: 'Properties' });
  await expect(props.getByRole('button', { name: /acme\/bob-api#48/ })).toBeVisible();
  await expect(main(page).getByText('decodeURIComponent').first()).toBeVisible();
  await props.getByRole('button', { name: /acme\/bob-api#48/ }).click();
  await expect(main(page).getByRole('heading', { name: 'Login returns 500 when the email has a plus sign' })).toBeVisible();
});
