import { expect, test, type Page } from './fixtures.js';
import { optionLabels, pick, popup, popupMenu } from './helpers.js';

/** BLG-623, BLG-1086: a Share sheet adds a friend in one pick and lists only who has it, each with what they can do. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shots = process.env.SHARE_SHOTS;

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('a worktree is shared by picking a friend: they’re in at once, and their row says what they can do', async ({ page }) => {
  const row = sidebar(page).getByRole('button', { name: 'webhook-retries', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await page.keyboard.press('ControlOrMeta+Alt+4');
  await page.getByRole('button', { name: 'Share this worktree' }).click();
  const sheet = page.getByRole('dialog', { name: /^Share “webhook-retries”/ });
  const people = sheet.getByRole('list', { name: 'People with access' });
  // Nobody but you yet, and one way in: no Share button, no level to pick first.
  await expect(people.getByRole('listitem')).toHaveCount(1);
  await expect(sheet.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
  if (shots) await sheet.screenshot({ path: `${shots}/01-share-empty.png` });

  await pick(sheet, 'Add a friend', 'bob');
  await expect(people.getByRole('listitem')).toHaveCount(2);
  const access = sheet.getByRole('combobox', { name: 'Access for bob' });
  await expect(access).toContainText('Can chat');
  await pick(sheet, 'Access for bob', 'Can see');
  await expect(access).toContainText('Can see');
  if (shots) await sheet.screenshot({ path: `${shots}/02-share-added.png` });

  await pick(sheet, 'Access for bob', 'Remove access');
  await expect(people.getByRole('listitem')).toHaveCount(1);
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

test('Hand off lives in Share: Send a Copy is the sheet’s other page, one pick and one Send (BLG-967, BLG-1086)', async ({ page }) => {
  const row = sidebar(page).getByRole('button', { name: 'webhook-retries', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  // No Hand Off of its own any more: ⌘K's "handoff" opens Share's Send a Copy page.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('handoff');
  await expect(page.getByRole('option', { name: /Hand Off to Someone/ })).toHaveCount(0);
  await page.getByRole('option', { name: /Send Someone a Copy/ }).click();
  const send = page.getByRole('dialog', { name: /^Send a copy of “webhook-retries”/ });
  const button = send.getByRole('button', { name: /^Send|^Checking/ });
  await expect(button).toBeDisabled();
  // Who can get the copy: the room's people with their agent, and friends, each saying which.
  const choices = send.getByRole('radiogroup', { name: 'Send a copy to' });
  // Everyone's Mac is asked as the page opens: the demo's bob in the room doesn't take work from
  // friends, so his row says so and can't be picked.
  const inRoom = choices.getByRole('radio', { name: /^bob/ }).first();
  await expect(inRoom).toContainText('bob has turned off work from friends');
  await expect(inRoom).toBeDisabled();
  if (shots) await send.screenshot({ path: `${shots}/07-send-cannot.png` });
  // bob the friend, over the network: the demo's network doesn't answer, so the button says it's
  // still asking (never a grey Send with no reason), then it goes ahead as before.
  const friend = choices.getByRole('radio', { name: /^bob/ }).nth(1);
  await expect(friend).toContainText('Friend');
  await friend.click();
  await expect(friend).toHaveAttribute('aria-checked', 'true');
  const asking = send.getByRole('button', { name: 'Checking bob’s computer…' });
  if (await asking.isVisible()) {
    await expect(asking).toBeDisabled();
    if (shots) await send.screenshot({ path: `${shots}/07-send-asking.png` });
  }
  await expect(send.getByRole('button', { name: 'Send to bob' })).toBeEnabled({ timeout: 15_000 });
  if (shots) {
    await send.screenshot({ path: `${shots}/07-send-light.png` });
    await page.emulateMedia({ colorScheme: 'dark' });
    await send.screenshot({ path: `${shots}/08-send-dark.png` });
    await page.emulateMedia({ colorScheme: 'light' });
  }

  // Back to sharing: the rarer things are behind •••, a handoff note among them.
  await send.getByRole('button', { name: 'Back' }).click();
  const sheet = page.getByRole('dialog', { name: /^Share “webhook-retries”/ });
  await expect(sheet.getByRole('button', { name: 'Send a Copy…' })).toBeVisible();
  await sheet.getByRole('button', { name: 'More sharing options' }).click();
  await expect(page.getByRole('menuitem', { name: /Write a Handoff Note/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /What Forks Bring/ })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/09-share-more.png` });
  await page.keyboard.press('Escape');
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
