import { expect, test, type Page } from './fixtures.js';

/** Tasks (docs/tasks-and-plans.md): the demo's board, a new task, a task's page, the board and the graph, a worktree's task, and the Archive. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page: Page) => page.locator('main');

async function openTasks(page: Page): Promise<void> {
  await page.goto('/');
  // Tasks lives under Work (BLG-197).
  await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
  await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Tasks' }).click();
  await expect(page.getByRole('tablist', { name: 'Show' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('makes a task, then works on its page', async ({ page }) => {
  await openTasks(page);
  await page.getByRole('button', { name: 'New Task', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'New Task' });
  await sheet.getByRole('button', { name: 'Write title and goal myself' }).click();
  await sheet.getByLabel('Title').fill('Cache the exchange rates');
  await sheet.getByLabel('Goal').fill('Fetch once an hour instead of on every request.');
  await sheet.getByRole('button', { name: 'Create Task' }).click();
  await expect(sheet).toBeHidden();
  const row = page.getByRole('row', { name: /Cache the exchange rates, Ready/ });
  await expect(row).toBeVisible();
  await row.click();

  // Its page: the goal from the sheet, its properties.
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Cache the exchange rates');
  await expect(page.getByRole('region', { name: 'Goal' })).toContainText('Fetch once an hour');
  const props = page.getByRole('complementary', { name: 'Properties' });

  // Status from its menu (2 = Ready, 3 = In Progress).
  await props.getByRole('button', { name: /^Ready$/ }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: /In Progress/ }).click();
  await expect(props).toContainText('In Progress');

  // Rename in place.
  const title = page.getByRole('textbox', { name: 'Title' });
  await title.fill('Cache exchange rates for an hour');
  await title.press('Enter');
  await expect(page.getByRole('region', { name: 'Activity' })).toContainText('renamed this to “Cache exchange rates for an hour”');

  // Acceptance criteria: written, then ticked.
  await page.getByRole('button', { name: 'Acceptance criteria' }).click();
  const area = page.getByRole('textbox', { name: 'Acceptance criteria' });
  await area.fill('- [ ] Rates are at most an hour old\n- [ ] One request an hour');
  await area.press('ControlOrMeta+Enter');
  const criteria = page.getByRole('region', { name: 'Acceptance criteria' });
  await criteria.getByRole('checkbox').first().click();
  await expect(criteria).toContainText('1 of 2');

  // A sub-task, and a comment.
  const subs = page.getByRole('region', { name: 'Sub-tasks' });
  await subs.getByLabel('New sub-task').fill('Pick a cache TTL');
  await subs.getByLabel('New sub-task').press('Enter');
  await expect(subs.getByRole('button', { name: /Pick a cache TTL/ })).toBeVisible();
  await page.getByLabel('Comment').fill('ECB updates once a day anyway.');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Activity' })).toContainText('ECB updates once a day anyway.');
});

test('Start on a task: a worktree named after it, Claude told it’s working on it, and you in its chat; back on the task, Open Worktree (BLG-55)', async ({ page }) => {
  await openTasks(page);
  await page.getByRole('button', { name: 'New Task', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'New Task' });
  await sheet.getByRole('button', { name: 'Write title and goal myself' }).click();
  await sheet.getByLabel('Title').fill('Receipt totals');
  await sheet.getByRole('button', { name: 'Create Task' }).click();
  await expect(sheet).toBeHidden();
  await page.getByRole('row', { name: /Receipt totals, Ready/ }).click();
  const key = (await page.getByRole('navigation', { name: 'Where this task is' }).locator('span').filter({ hasText: /^[A-Z]+-\d+$/ }).first().textContent())!;
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  // In the new worktree's chat, Claude asked to work on it.
  await expect(page.getByRole('navigation', { name: 'Where this task is' })).toHaveCount(0, { timeout: 15_000 });
  await expect(main(page)).toContainText(`You're working on ${key}`);
  await expect(sidebar(page)).toContainText(`${key.toLowerCase()}-receipt-totals`);
  // The task is In Progress with your Claude on it, and its page goes to the worktree now.
  await openTasks(page);
  await page.getByRole('tablist', { name: 'Show' }).getByRole('tab', { name: /^All/ }).click();
  await page.getByRole('row', { name: /Receipt totals, In Progress/ }).click();
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open Worktree' })).toBeVisible();
});
