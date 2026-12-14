import { expect, test, type Page } from './fixtures.js';

/** The Files page (BLG-1313): this Mac's files from its places, the folders you share, and friends' synced folders (against the demo). */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const side = (page: Page) => page.getByRole('navigation', { name: 'Places and shared folders' });
const folder = (page: Page) => page.getByRole('region', { name: 'Folder' });
const shots = process.env.BELUGA_SHOTS;
const shot = async (page: Page, name: string): Promise<void> => {
  if (shots) await page.screenshot({ path: `${shots}/${name}` });
};

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await page.getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Files/ }).click();
});

test('Files opens at the Desktop, and goes into folders and back up', async ({ page }) => {
  await expect(side(page).getByRole('button', { name: 'Desktop' })).toBeVisible();
  const list = folder(page).getByRole('listbox');
  await expect(list.getByRole('option', { name: 'Key and Board' })).toBeVisible();
  await expect(folder(page).getByRole('navigation', { name: 'Folder path' })).toContainText('Desktop');
  await shot(page, '01-files-desktop.png');

  await list.getByRole('option', { name: 'Key and Board' }).dblclick();
  await expect(folder(page).getByRole('listbox').getByRole('option', { name: 'plan.md' })).toBeVisible();
  await folder(page).getByRole('navigation', { name: 'Folder path' }).getByRole('button', { name: 'Desktop' }).click();
  await expect(folder(page).getByRole('listbox').getByRole('option', { name: 'screenshot.png' })).toBeVisible();

  await side(page).getByRole('button', { name: 'Documents' }).click();
  await expect(folder(page).getByRole('listbox').getByRole('option', { name: 'Roadmap.md' })).toBeVisible();
});

test('a new folder is named in place', async ({ page }) => {
  await folder(page).getByRole('button', { name: 'New Folder' }).click();
  const input = folder(page).getByRole('textbox', { name: 'New name' });
  await expect(input).toBeFocused();
  await input.fill('Sketches');
  await input.press('Enter');
  await expect(folder(page).getByRole('listbox').getByRole('option', { name: 'Sketches' })).toBeVisible();
});

test('a folder shared to sync shows who has it, under Shared by You', async ({ page }) => {
  const list = folder(page).getByRole('listbox');
  await list.getByRole('option', { name: 'Key and Board' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Share Folder…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Share a Folder' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radio', { name: 'Only…' }).click();
  await sheet.getByRole('checkbox', { name: /bob/ }).first().check();
  await sheet.getByRole('radio', { name: 'Add, change and remove' }).click();
  await expect(sheet.getByText(/A synced folder: they can link it/)).toBeVisible();
  await shot(page, '02-share-sheet-sync.png');
  await sheet.getByRole('button', { name: 'Share', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();

  const mine = side(page).getByRole('button', { name: /Key and Board.*Synced with bob/ });
  await expect(mine).toBeVisible();
  await mine.click();
  const card = folder(page).getByRole('region', { name: 'Shared with bob' });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Synced folder');
  await expect(card).toContainText('hasn’t synced it to their Mac yet');
  await shot(page, '03-shared-by-you.png');
});

test('a friend’s synced folder offers a copy on this Mac, and takes new folders', async ({ page }) => {
  const theirs = side(page).getByRole('button', { name: /api.*bob · synced folder/ });
  await expect(theirs).toBeVisible({ timeout: 15_000 });
  await theirs.click();
  await expect(folder(page).getByRole('region', { name: 'Sync to this Mac' })).toContainText('Keep a copy of api on this Mac');
  await expect(folder(page).getByRole('listbox').getByRole('option').first()).toBeVisible();
  await shot(page, '04-friend-synced-folder.png');

  await folder(page).getByRole('button', { name: 'New Folder' }).click();
  await expect(folder(page).getByRole('listbox').getByRole('option', { name: 'untitled folder' })).toBeVisible();
});

test('a friend’s read-only folder says so', async ({ page }) => {
  const theirs = side(page).getByRole('button', { name: /notes.*mia · read-only/ });
  await expect(theirs).toBeVisible({ timeout: 15_000 });
  await theirs.click();
  await expect(folder(page)).toContainText('Read-only. mia shares this');
  await expect(folder(page).getByRole('button', { name: 'New Folder' })).toHaveCount(0);
});
