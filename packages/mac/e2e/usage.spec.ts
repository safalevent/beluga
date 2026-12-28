import { expect, test, type Page } from './fixtures.js';

/** The Usage view against the demo: plan meters, this week, disk by project, sorting, and putting things away. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const breakdown = (page: Page) => page.getByRole('table', { name: 'Disk and agent usage by workspace' });

async function openUsage(page: Page): Promise<void> {
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'Usage', exact: true }).click();
  await expect(page.getByText('in worktrees')).toBeVisible();
}

test('shows your plan, this week, and disk space by project', async ({ page }) => {
  await openUsage(page);
  const claude = page.getByRole('region', { name: 'Claude usage' });
  await expect(claude.getByRole('meter', { name: /5-hour: \d+% used/ })).toBeVisible();
  await expect(claude.getByRole('meter', { name: /Weekly: \d+% used/ })).toBeVisible();
  // Friends' windows, compact: every provider of theirs that shares a plan.
  const friends = page.getByRole('list', { name: 'Friends’ agent plan usage' });
  await expect(friends.getByRole('meter', { name: /^bob’s Claude: 5-hour/ })).toBeVisible();
  await expect(friends.getByRole('meter', { name: /^mia’s Codex: 5-hour/ })).toBeVisible();
  // A bar a day, this week's tokens and cost on top.
  await expect(page.getByRole('list', { name: 'Agent tokens per day, by project' }).getByRole('listitem')).toHaveCount(14);
  // Disk by project: a segment per project, and its legend jumps to the project's rows.
  const stack = page.getByRole('group', { name: 'Disk space by project' });
  await expect(stack.getByRole('button', { name: /^bob-api: / })).toBeVisible();
  await expect(breakdown(page).getByRole('rowheader', { name: /bob-api/ })).toBeVisible();
});
