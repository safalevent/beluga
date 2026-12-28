import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * A project's right-click and ⋯ menus: the item under the pointer lights up, choosing one does
 * only that (not also open the project), and Delete Project… asks before it removes anything.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const project = (page: Page, name: string) => sidebar(page).locator('[data-drag^="project:"]').filter({ has: page.getByText(name, { exact: true }) }).first();

async function addRepo(page: Page, name: string): Promise<string> {
  const dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-e2e-menu-')), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  await sidebar(page).getByRole('button', { name: /Add a project/ }).first().click();
  await page.getByRole('menuitem', { name: 'Add Projects…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add projects' });
  await sheet.getByRole('textbox', { name: 'Folder path' }).fill(dir);
  await sheet.getByRole('button', { name: 'Add', exact: true }).last().click();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(project(page, name)).toBeVisible();
  return dir;
}

test.use({ viewport: { width: 1440, height: 1600 } });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('Delete Project… asks first; it leaves Beluga and the folder is never touched', async ({ page }) => {
  const dir = await addRepo(page, 'del-one');
  await project(page, 'del-one').click({ button: 'right' });
  const del = page.getByRole('menuitem', { name: 'Delete Project…' });
  // At the bottom, after Hide Project.
  const items = await page.getByRole('menuitem').allTextContents();
  expect(items.slice(-2)).toEqual(['Hide Project', 'Delete Project…']);
  await del.click();
  const alert = page.getByRole('alertdialog', { name: 'Delete “del-one” from Beluga?' });
  await expect(alert).toBeVisible();
  // No way to send the folder anywhere from here.
  await expect(alert.getByRole('checkbox')).toHaveCount(0);
  await expect(alert).toContainText('isn’t touched');
  await page.screenshot({ path: '../../.beluga/scratch/02-delete-project-alert.png' });
  // Cancel does nothing.
  await alert.getByRole('button', { name: 'Cancel' }).click();
  await expect(project(page, 'del-one')).toBeVisible();

  await project(page, 'del-one').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete Project…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete from Beluga' }).click();
  await expect(project(page, 'del-one')).toHaveCount(0);
  // Not hidden: gone from Beluga (and still gone after a reload).
  await page.reload();
  await expect(sidebar(page)).toBeVisible();
  await expect(project(page, 'bob-api')).toBeVisible();
  await expect(project(page, 'del-one')).toHaveCount(0);
  expect(existsSync(path.join(dir, 'README.md'))).toBe(true);
});
