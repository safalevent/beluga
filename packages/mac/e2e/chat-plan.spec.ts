import { expect, test, type Page } from './fixtures.js';

/**
 * A chat's own plan (chatPlans, BLG-418): "turn this into a plan" opens the Plan tab in the right
 * panel, at the Plan page's proportions, and the draft fills it; Close keeps it as an earlier plan,
 * read-only; New Plan starts the next one. With the pref off, the chat's panel is as it was.
 */

test.describe.configure({ mode: 'serial' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
const planTab = (page: Page) => panel(page).getByRole('tab', { name: 'Plan', exact: true });
const box = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();

/** The demo's chat in bob-api (its project unfolded when it's folded). */
async function openChat(page: Page): Promise<void> {
  const chat = sidebar(page).getByRole('button', { name: 'How do deploys work?' });
  if (!(await chat.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await chat.click();
}

/** An item of the plan's ••• menu. */
async function planMenu(page: Page, item: string): Promise<void> {
  await panel(page).getByRole('button', { name: 'Plan Options' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

const zoomOf = (page: Page) => panel(page).locator('.react-flow__viewport').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);

async function chatPlans(page: Page, on: boolean): Promise<void> {
  // The window takes keys once its sidebar is there.
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await page.getByRole('tab', { name: 'Options', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Chat plans' });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
  await page.keyboard.press('Escape');
}

test('with chatPlans off, a chat’s panel has no Plan tab', async ({ page }) => {
  await page.goto('/');
  await openChat(page);
  await expect(panel(page).getByRole('tab', { name: 'Files' })).toBeVisible();
  await expect(planTab(page)).toHaveCount(0);
});

test('“turn this into a plan” opens the Plan tab at the Plan page’s proportions; Close, New Plan and the earlier plan', async ({ page }) => {
  await page.goto('/');
  await chatPlans(page, true);
  await openChat(page);
  await expect(planTab(page)).toHaveCount(0);
  const side = (await sidebar(page).boundingBox())!.width;

  await box(page).fill('Turn this into a plan');
  await box(page).press('Enter');
  // The chat is the plan's home now: its tab opens by itself, and the draft fills it live.
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
  await expect(panel(page).getByRole('button', { name: 'Approve Plan' })).toBeVisible({ timeout: 30_000 });
  await expect(panel(page)).toContainText('Groundwork');

  // As wide as the window less the sidebar (which keeps its width) and the Plan page's 380 px chat; other tabs keep their width.
  const window = page.viewportSize()!.width;
  await expect.poll(async () => (await panel(page).boundingBox())!.width).toBeCloseTo(window - side - 380, -1);
  expect((await sidebar(page).boundingBox())!.width).toBe(side);
  const wide = (await panel(page).boundingBox())!.width;
  await panel(page).getByRole('tab', { name: 'Files' }).click();
  await expect.poll(async () => (await panel(page).boundingBox())!.width).toBeLessThan(wide - 100);
  await planTab(page).click();
  await expect.poll(async () => (await panel(page).boundingBox())!.width).toBeCloseTo(wide, 0);

  // The plan has the tab's height: the terminal's dock is folded to its tabs here (and only here), and the canvas reads.
  await expect(panel(page).getByRole('button', { name: 'Show the terminal dock' })).toBeVisible();
  await expect.poll(() => zoomOf(page)).toBeGreaterThanOrEqual(0.55);
  await panel(page).getByRole('tab', { name: 'Files' }).click();
  await expect(panel(page).getByRole('button', { name: 'Hide the terminal dock' })).toBeVisible();
  await planTab(page).click();

  // Opened under the plan, the dock stays so, and a short canvas still reads.
  await panel(page).getByRole('button', { name: 'Show the terminal dock' }).click();
  await expect.poll(async () => (await panel(page).locator('.react-flow').boundingBox())!.height).toBeLessThan(500);
  await expect.poll(() => zoomOf(page)).toBeGreaterThanOrEqual(0.55);
  await panel(page).getByRole('button', { name: 'Hide the terminal dock' }).click();

  // The chat beside it: Send is inside the message box, whatever the chip says.
  const card = (await page.locator('main [data-chat-box]').boundingBox())!;
  const send = (await page.locator('main').getByRole('button', { name: 'Send', exact: true }).boundingBox())!;
  expect(send.x + send.width).toBeLessThanOrEqual(card.x + card.width);

  // The list scrolls under nothing: its tools are above it.
  await panel(page).getByRole('tab', { name: 'List' }).click();
  const tools = (await panel(page).getByRole('tablist', { name: 'Show' }).boundingBox())!;
  const list = (await panel(page).getByRole('region', { name: 'Groundwork' }).locator('xpath=ancestor::*[contains(@class, "outline")][1]').boundingBox())!;
  expect(tools.y + tools.height).toBeLessThanOrEqual(list.y);
  await panel(page).getByRole('tab', { name: 'Canvas' }).click();

  // One click to the plan's page, the same chat beside it, and one click back.
  await panel(page).getByRole('button', { name: 'Open the Whole Plan' }).click();
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toBeVisible();
  await page.getByRole('button', { name: 'Open the Whole Conversation' }).click();
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');

  // Close, after a confirm: no current plan, New Plan, and the closed one among the earlier plans.
  await planMenu(page, 'Close Plan…');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Close Plan' }).click();
  await expect(panel(page).getByRole('button', { name: 'New Plan' })).toBeVisible();
  await expect(panel(page).getByRole('region', { name: 'Earlier Plans' }).getByRole('button')).toHaveCount(1);

  // New Plan: the chat's agent opens the next one, and its draft shows.
  await panel(page).getByRole('button', { name: 'New Plan' }).click();
  await expect(panel(page).getByRole('button', { name: 'Approve Plan' })).toBeVisible({ timeout: 30_000 });

  // The earlier plan opens read-only: nothing to approve, close, start or rename.
  await planMenu(page, 'Earlier Plans');
  await page.getByRole('menuitem', { name: /Closed/ }).press('Enter');
  await expect(panel(page).getByText('Earlier plan · read-only')).toBeVisible();
  await expect(panel(page)).toContainText('Groundwork');
  await expect(panel(page).getByRole('button', { name: 'Approve Plan' })).toHaveCount(0);
  await panel(page).getByRole('button', { name: 'Plan Options' }).click();
  await expect(page.getByRole('menuitem', { name: 'Earlier Plans' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Close Plan…' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel(page).getByRole('textbox', { name: 'Plan name' })).toHaveAttribute('readonly', '');
  await panel(page).getByRole('button', { name: 'Current Plan' }).click();
  await expect(panel(page).getByRole('button', { name: 'Approve Plan' })).toBeVisible();
});

test('a chat in no project opens a plan across two: a task with no project holds Approve back, then they all go on one board', async ({ page }) => {
  await page.goto('/');
  await chatPlans(page, true);
  await page.getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  await box(page).fill('How should we split the checkout work?');
  await box(page).press('Enter');
  await expect(page.locator('main')).toContainText(/How should we split/);
  await box(page).fill('Turn this into a plan');
  await box(page).press('Enter');
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
  const approve = panel(page).getByRole('button', { name: 'Approve Plan' });
  await expect(approve).toBeVisible({ timeout: 30_000 });
  // The chat is the plan's row among your chats.
  const chats = sidebar(page).locator('section').filter({ has: page.getByRole('button', { name: 'Chats', exact: true }) });
  await expect(chats.locator('[data-plan-row]')).toHaveCount(1);

  // Each task says its project; one has none yet.
  await panel(page).getByRole('tab', { name: 'List' }).click();
  const task = (name: string) => panel(page).getByRole('listitem').filter({ hasText: name });
  await expect(task('Endpoints')).toContainText('bob-api');
  await expect(task('Screens')).not.toContainText('bob-api');
  const pick = task('Docs and changelog').getByRole('button', { name: 'Pick a project for this task' });
  await approve.click();
  await expect(page.getByText(/“Docs and changelog” has no project to run in/)).toBeVisible();

  await pick.click();
  await page.getByRole('menuitem', { name: 'bob-api' }).or(page.getByRole('menuitemcheckbox', { name: 'bob-api' })).click();
  await expect(pick).toHaveCount(0);
  await approve.click();
  await expect(approve).toHaveCount(0);
  await expect(task('Endpoints')).toContainText(/[A-Z]+-\d+/);
});
