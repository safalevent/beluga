import { expect, test, type Page } from './fixtures.js';
import { optionLabels, pick, popup } from './helpers.js';

/** BLG-623, BLG-1086: a Share sheet adds a friend in one pick and lists only who has it, each with what they can do. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shots = process.env.SHARE_SHOTS;

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('a shared worktree has a green dot in the sidebar; changing access from the project keeps it to that worktree (BLG-940)', async ({ page }) => {
  const nav = sidebar(page);
  const row = nav.getByRole('button', { name: 'webhook-retries', exact: true });
  if (!(await row.isVisible())) await nav.getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  const dot = (name: string) => nav.getByRole('button', { name, exact: true }).getByRole('img', { name: /^Shared with/ });
  await expect(dot('webhook-retries')).toHaveCount(0);

  await row.click();
  await page.keyboard.press('ControlOrMeta+Alt+4');
  await page.getByRole('button', { name: 'Share this worktree' }).click();
  const sheet = page.getByRole('dialog', { name: /^Share “webhook-retries”/ });
  await pick(sheet, 'Add a friend', 'bob');
  await pick(sheet, 'Access for bob', 'Can see');
  await expect(sheet.getByRole('combobox', { name: 'Access for bob' })).toContainText('Can see');
  await sheet.getByRole('button', { name: 'Done' }).click();

  // Only that worktree: its row has the dot, saying who; the project's others don't.
  await expect(dot('webhook-retries')).toHaveAttribute('aria-label', 'Shared with bob');
  const others = nav.locator('[data-kind="worktree"]').filter({ hasNot: page.getByRole('img', { name: /^Shared with/ }) });
  await expect(others.first()).toBeVisible();
  if (shots) {
    await nav.screenshot({ path: `${shots}/04-sidebar-shared-light.png` });
    await page.emulateMedia({ colorScheme: 'dark' });
    await nav.screenshot({ path: `${shots}/05-sidebar-shared-dark.png` });
    await page.emulateMedia({ colorScheme: 'light' });
  }

  // The project's Share with…: bob has one worktree; giving him more to do there doesn't hand him the whole project.
  await nav.getByRole('button', { name: 'bob-api' }).first().click({ button: 'right', position: { x: 60, y: 10 } });
  await page.getByRole('menuitem', { name: 'Share with…' }).click();
  const project = page.getByRole('dialog', { name: /^Share “bob-api”/ });
  const bob = project.getByRole('listitem').filter({ hasText: 'bob' });
  await expect(bob).toContainText('one worktree');
  await pick(project, 'Access for bob', 'Can chat');
  await expect(project.getByRole('combobox', { name: 'Access for bob' })).toContainText('Can chat');
  await expect(bob).toContainText('one worktree');
  if (shots) await project.screenshot({ path: `${shots}/06-project-sheet-one-worktree.png` });
  await project.getByRole('button', { name: 'Done' }).click();
  await expect(dot('webhook-retries')).toBeVisible();
  await expect(others.first()).toBeVisible();
});

test('one ladder of what a friend can do: see, chat, fork, with a switch for secrets (BLG-1019, BLG-1086)', async ({ page }) => {
  const row = sidebar(page).getByRole('button', { name: 'webhook-retries', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await page.keyboard.press('ControlOrMeta+Alt+4');
  await page.getByRole('button', { name: 'Share this worktree' }).click();
  const sheet = page.getByRole('dialog', { name: /^Share “webhook-retries”/ });
  // bob may have it from the test before: mia, the one who doesn't.
  await pick(sheet, 'Add a friend', 'mia');
  const access = sheet.getByRole('combobox', { name: 'Access for mia' });
  const labels = await optionLabels(popup(sheet, 'Access for mia'));
  expect(labels.map((l) => l.split('\n')[0]!.trim())).toEqual(['Can see', 'Can chat', 'Can fork', 'Remove access']);
  // Secrets are a switch that shows with "Can fork", off until you turn it on.
  const secrets = sheet.getByRole('switch', { name: 'Include secrets for mia' });
  await expect(secrets).toHaveCount(0);
  await pick(sheet, 'Access for mia', 'Can fork');
  await expect(access).toContainText('Can fork');
  await expect(secrets).toHaveAttribute('aria-checked', 'false');
  await secrets.click();
  await expect(secrets).toHaveAttribute('aria-checked', 'true');
  await expect(access).toContainText('Can fork');
  if (shots) {
    await sheet.screenshot({ path: `${shots}/10-levels-fork-secrets.png` });
    await popup(sheet, 'Access for mia').click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/11-levels-menu.png` });
    await page.keyboard.press('Escape');
  }
  await pick(sheet, 'Access for mia', 'Remove access');
});
