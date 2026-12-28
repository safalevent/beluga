import { expect, test, type Page } from './fixtures.js';
import { termText } from './helpers.js';

/** The Mac app's web view against a real Beluga (the demo): what you click does what it says. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');

async function openWorkspace(page: Page, name = 'add-auth'): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name, exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test("talks to Claude in a workspace and shows its run", async ({ page }) => {
  await openWorkspace(page);
  // The center is always the conversation (its changes, files and terminal are in the right panel).
  await expect(composer(page)).toHaveAttribute('placeholder', /add-auth/);
  await composer(page).fill('Add a health check endpoint');
  await composer(page).press('Enter');
  await expect(page.getByText('Add a health check endpoint').last()).toBeVisible();
  await expect(page.locator('[data-turn="done"]').last()).toBeVisible({ timeout: 20_000 });
});

test('⌘J shows the terminal in the right panel and runs a command in it', async ({ page }) => {
  await openWorkspace(page);
  // Each place has its own panel tab: wait until the workspace is the one showing.
  await expect(composer(page)).toHaveAttribute('placeholder', /add-auth/);
  await page.keyboard.press('ControlOrMeta+J');
  const term = page.getByRole('complementary', { name: 'Panel' }).getByRole('region', { name: 'Terminal' });
  await expect(term).toBeVisible();
  await term.locator('.xterm').click();
  await page.keyboard.type('echo dock-$((6*7))\n');
  await expect.poll(() => termText(term), { timeout: 15_000 }).toContain('dock-42');
  await page.keyboard.press('ControlOrMeta+J');
  await expect(term).toBeHidden();
});

test('adds a project from the Add Projects sheet, with its own icon', async ({ page }) => {
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const repo = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-e2e-repo-')), 'pixel-app');
  mkdirSync(path.join(repo, 'public'), { recursive: true });
  writeFileSync(path.join(repo, 'public/favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="red"/></svg>');
  execFileSync('git', ['init', '-q', repo]);
  await sidebar(page).getByRole('button', { name: /Add a project/ }).first().click();
  await page.getByRole('menuitem', { name: 'Add Projects…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add projects' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('textbox', { name: 'Folder path' }).fill(repo);
  await sheet.getByRole('button', { name: 'Add', exact: true }).last().click();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toBeHidden();
  const row = sidebar(page).getByRole('button', { name: /^pixel-app/ }).first();
  await expect(row).toBeVisible();
  await expect(row.locator('img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
  // Nothing in it yet: no fold arrow (a project with worktrees keeps its own).
  await expect(sidebar(page).getByRole('button', { name: /^(Fold|Show what's in) pixel-app/ })).toHaveCount(0);
  // Your own bob-api (it has worktrees) keeps its fold arrow; bob's shared copy below has its own, not counted here.
  await expect(sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).getByRole('button', { name: /^(Fold|Show what's in) bob-api/ })).toHaveCount(1);
  if (process.env.SHOTS) await sidebar(page).screenshot({ path: `${process.env.SHOTS}/sidebar-empty-project.png` });
});

// ---- the notification centre (the bell in the toolbar)

const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ }).first();
const centre = (page: Page) => page.getByRole('dialog', { name: 'Notifications' });

test('what waits for you is answered in the bell, and opens where it lives', async ({ page }) => {
  await bell(page).click();
  const waiting = centre(page).getByRole('region', { name: 'Waiting for you' });
  await expect(bell(page)).toHaveAccessibleName(/4 waiting for you/);
  // Two whales ask something too. Someone at the door: let in right here.
  const knock = waiting.getByRole('listitem').filter({ hasText: 'zoe wants to come in' });
  await expect(knock).toContainText('Room');
  if (process.env.SHOTS) await centre(page).screenshot({ path: `${process.env.SHOTS}/bell-waiting.png` });
  await knock.getByRole('button', { name: 'Let in' }).click();
  await expect(knock).toHaveCount(0);
  await expect(bell(page)).toHaveAccessibleName(/3 waiting for you/);
  // A merge held for you: clicking it opens the run, where it waits.
  await waiting.getByRole('button', { name: /Merge the fix for #48\?/ }).click();
  await expect(centre(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Merge', exact: true }).first()).toBeVisible();
});
