import { expect, test, type Page } from './fixtures.js';
import { openWork } from './helpers.js';

/**
 * A refused action says why (BLG-1687). The window draws no toast pop-ups since BLG-1411, so errors
 * and warnings show as one slim line at its bottom. Here the daemon refuses one method (its answer
 * replaced on the way, as a real refusal comes back), and the line says the daemon's reason in
 * Tasks, Plans and the sidebar.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const line = (page: Page) => page.locator('[data-error-line="error"]');

/** Calls of `method` come back refused with `why`, as the daemon answers a refusal. */
async function refuse(page: Page, method: string, why: string): Promise<void> {
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const frame = typeof message === 'string' && message.startsWith('{') ? (JSON.parse(message) as { t?: string; id?: string; method?: string }) : undefined;
      if (frame?.t === 'call' && frame.method === method) ws.send(JSON.stringify({ t: 'result', id: frame.id, ok: false, error: why }));
      else server.send(message);
    });
  });
}

async function openTasks(page: Page): Promise<void> {
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
  await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Tasks' }).click();
}

test('Tasks: a status change the daemon refuses says why, in the window’s line', async ({ page }) => {
  await refuse(page, 'board.move', 'The board is read-only while it syncs with Linear.');
  await openTasks(page);
  await page.getByRole('row', { name: /, Ready/ }).first().click();
  const props = page.getByRole('complementary', { name: 'Properties' });
  await props.getByRole('button', { name: /^Ready$/ }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: /In Progress/ }).click();
  await expect(line(page)).toContainText('The board is read-only while it syncs with Linear.');
  await page.screenshot({ path: '../../.beluga/scratch/errors-visible/01-tasks.png' });
  // Close takes it away.
  await line(page).getByRole('button', { name: 'Close' }).click();
  await expect(line(page)).toHaveCount(0);
});

test('Tasks: a sheet that says the refusal itself is not repeated by the line', async ({ page }) => {
  await refuse(page, 'board.create', 'The board is read-only while it syncs with Linear.');
  await openTasks(page);
  await page.getByRole('button', { name: 'New Task', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'New Task' });
  await sheet.getByRole('button', { name: 'Write title and goal myself' }).click();
  await sheet.getByLabel('Title').fill('Cache the exchange rates');
  await sheet.getByRole('button', { name: 'Create Task' }).click();
  await expect(sheet).toContainText('The board is read-only while it syncs with Linear.');
  await page.waitForTimeout(600);
  await expect(page.locator('[data-error-line]')).toHaveCount(0);
});

test('Plans: a change to a plan the daemon refuses says why', async ({ page }) => {
  await refuse(page, 'plans.setPaused', 'This plan is finished: it can’t pause.');
  await page.goto('/');
  await openWork(page, 'Plans');
  if (!(await page.getByRole('button', { name: 'Project: bob-api' }).isVisible())) {
    await page.getByRole('button', { name: /^Project: / }).click();
    await page.getByRole('menuitem', { name: /bob-api/ }).click();
  }
  await page.locator('main').getByRole('button', { name: /^Card checkout for launch,/ }).click();
  await expect(page.locator('main [data-ready="true"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Plan Options' }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Pause' }).click();
  await expect(line(page)).toContainText('This plan is finished: it can’t pause.');
  await page.screenshot({ path: '../../.beluga/scratch/errors-visible/02-plans.png' });
});

test('the sidebar: a project change the daemon refuses says why', async ({ page }) => {
  await refuse(page, 'projects.setIcon', 'bob-api’s folder is read-only.');
  await page.goto('/');
  await sidebar(page).getByText('bob-api', { exact: true }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Use the Project’s Own Icon' }).click();
  await expect(line(page)).toContainText('bob-api’s folder is read-only.');
  await page.screenshot({ path: '../../.beluga/scratch/errors-visible/03-sidebar.png' });
});
