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
