import { expect, test } from './fixtures.js';
import { openWork } from './helpers.js';

/** A board's own pipeline (B2-12): add, rename, reorder and remove stages; a task moves into the new one; a synced board has no editor. */

const SHOTS = process.env.TASK_PIPELINE_SHOTS;
const KEY = `lin_api_${'d'.repeat(40)}`;

test('edits a board’s pipeline and moves a task through the new stage', async ({ page }) => {
  await page.goto('/');
  await openWork(page, 'Tasks');
  await expect(page.getByRole('tablist', { name: 'Show' })).toBeVisible();
  await page.getByRole('button', { name: 'Tasks Options' }).click();
  await page.getByRole('menuitem', { name: 'Pipeline…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Pipeline' });
  await expect(sheet.getByLabel('Stage name')).toHaveCount(7);

  // Rename Ready, remove Backlog, add QA (works like In Review) and move it up under In Review.
  await sheet.getByLabel('Stage name').nth(1).fill('Up Next');
  await sheet.getByRole('button', { name: 'Remove Backlog' }).click();
  await sheet.getByRole('button', { name: 'Add Stage' }).click();
  await sheet.getByLabel('Stage name').last().fill('QA');
  await sheet.getByRole('combobox', { name: 'Works like' }).last().click();
  await page.getByRole('option', { name: 'In Review', exact: true }).click();
  for (let n = 0; n < 3; n++) await sheet.getByRole('button', { name: 'Move QA up' }).click();
  await expect(sheet.getByLabel('Stage name').nth(3)).toHaveValue('QA');
  // Without a Done stage it can't be saved.
  await sheet.getByRole('button', { name: 'Remove Done' }).click();
  await expect(sheet.getByRole('alert')).toContainText('Keep a stage for Done');
  await expect(sheet.getByRole('button', { name: 'Save' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Again, saved this time.
  await page.getByRole('button', { name: 'Tasks Options' }).click();
  await page.getByRole('menuitem', { name: 'Pipeline…' }).click();
  await sheet.getByLabel('Stage name').nth(1).fill('Up Next');
  await sheet.getByRole('button', { name: 'Add Stage' }).click();
  await sheet.getByLabel('Stage name').last().fill('QA');
  await sheet.getByRole('combobox', { name: 'Works like' }).last().click();
  await page.getByRole('option', { name: 'In Review', exact: true }).click();
  for (let n = 0; n < 3; n++) await sheet.getByRole('button', { name: 'Move QA up' }).click();
  if (SHOTS) await sheet.screenshot({ path: `${SHOTS}/01-pipeline-sheet.png` });
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();

  // A new task lands in the renamed Ready stage; its Status menu lists the stages, QA among them.
  await page.getByRole('button', { name: 'New Task', exact: true }).first().click();
  const make = page.getByRole('dialog', { name: 'New Task' });
  await make.getByRole('button', { name: 'Write title and goal myself' }).click();
  await make.getByLabel('Title').fill('Check the invoices');
  await make.getByRole('button', { name: 'Create Task' }).click();
  await expect(make).toBeHidden();
  await page.getByRole('tablist', { name: 'Display' }).getByRole('tab', { name: 'Board' }).click();
  const board = page.getByRole('list', { name: 'Board' });
  await expect(board.getByRole('listitem', { name: /^Up Next/ })).toContainText('Check the invoices');
  await board.getByText('Check the invoices').click();
  const props = page.getByRole('complementary', { name: 'Properties' });
  await props.getByRole('button', { name: /^Up Next$/ }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'QA' }).click();
  await expect(props).toContainText('QA');
  await expect(page.getByRole('region', { name: 'Activity' })).toContainText('QA');
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press('Escape');
  await expect(board.getByRole('listitem', { name: /^QA/ })).toContainText('Check the invoices');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/02-board-with-qa.png` });
});

test('a board synced with Linear has no Pipeline… and keeps the built-in stages', async ({ page }) => {
  await page.goto('/');
  await openWork(page, 'Tasks');
  await page.getByRole('button', { name: 'Tasks Options' }).click();
  await page.getByRole('menuitem', { name: 'Sync with Linear or Jira…' }).click();
  const sheet = page.getByRole('dialog', { name: /^Sync .+ with Linear$/ });
  await sheet.getByLabel('API key').fill(KEY);
  await sheet.getByRole('button', { name: 'Check Key' }).click();
  await expect(sheet.getByText('Checked: Acme.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Connect' }).click();
  await page.getByRole('dialog', { name: /syncs with Linear$/ }).getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Tasks Options' }).click();
  await expect(page.getByRole('menuitem', { name: 'Sync Now' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Pipeline…' })).toHaveCount(0);
});
