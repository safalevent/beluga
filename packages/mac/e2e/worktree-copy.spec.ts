import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

/**
 * How new worktrees are made (BLG-1051): a project's New worktrees setting (Automatic, Full copy,
 * Instant copy) with the sentence that says what it does there and why, and the new-worktree box's
 * Copy field for one worktree, where an instant copy can be made.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');

async function both(page: Page, el: Locator, name: string): Promise<void> {
  await page.waitForTimeout(400);
  await el.screenshot({ path: path.join(SHOTS, `${name}-light.png`) });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(300);
  await el.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
}

test('a project picks how its worktrees are made, and says why', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar).toBeVisible();

  await sidebar.getByRole('button', { name: 'bob-api', exact: true }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Project Settings…' }).click();
  const sheet = page.getByRole('dialog', { name: 'bob-api Settings' });
  const field = sheet.getByRole('combobox', { name: 'New worktrees' });
  await expect(field).toBeVisible();
  // Automatic says what it does for this project: a small one gets full copies.
  await expect(sheet.getByText(/^Full copy: .* is quick to check out|can’t make instant copies|another disk/)).toBeVisible();
  await expect(sheet.getByText(/ free$/)).toBeVisible();
  await both(page, sheet, 'worktree-copy-auto');

  await field.click();
  await page.getByRole('option', { name: /^Instant copy(?! with)/ }).click();
  await expect(sheet.getByText('Will be yours').first()).toBeVisible();
  await both(page, sheet, 'worktree-copy-instant');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();

  // Opened again: it's the project's own now.
  await sidebar.getByRole('button', { name: 'bob-api', exact: true }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Project Settings…' }).click();
  await expect(sheet.getByRole('combobox', { name: 'New worktrees' })).toContainText('Instant copy');
  await expect(sheet.getByText('Your settings').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // Its new-worktree box says this one will be an instant copy, and can make it a full one.
  await sidebar.getByRole('button', { name: 'bob-api', exact: true }).first().click();
  const copy = page.getByRole('combobox', { name: 'Copy' });
  await expect(copy).toContainText('Instant copy');
  await both(page, page.locator('body'), 'worktree-copy-box');
  await copy.click();
  await page.getByRole('option', { name: /Full copy/ }).click();
  await expect(copy).toContainText('Full copy');
});

test('What’s a Dev Drive? explains it with a picture, and each of its three ways does what it says', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar).toBeVisible();
  // Only Windows offers it (Project Settings › New worktrees): opened here the way that link opens it.
  await sidebar.getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await page.getByRole('button', { name: 'Project Settings…' }).click();
  const settings = page.getByRole('dialog', { name: 'bob-api Settings' });
  await expect(settings).toBeVisible();
  const id = await settings.evaluate(async () => {
    const sheets = (await import('/src/lib/sheets.ts')) as typeof import('../src/lib/sheets.js');
    const current = sheets.currentSheet?.() as { projectId?: string } | undefined;
    return current?.projectId ?? '';
  });
  expect(id).not.toBe('');
  const open = (fromSettings: boolean) =>
    page.evaluate(
      async ({ projectId, fromSettings }) => {
        const sheets = (await import('/src/lib/sheets.ts')) as typeof import('../src/lib/sheets.js');
        sheets.openSheet({ kind: 'dev_drive', projectId, fromSettings });
      },
      { projectId: id, fromSettings },
    );
  await open(true);
  const sheet = page.getByRole('dialog', { name: 'Make worktrees instant with a Dev Drive' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('Today', { exact: true })).toBeVisible();
  await expect(sheet.getByText('On a Dev Drive', { exact: true })).toBeVisible();
  await expect(sheet.getByText(/Beluga moves bob-api onto it\./)).toBeVisible();
  await expect(sheet.getByText(/You can change this any time in bob-api’s Project Settings/)).toBeVisible();
  // Beluga does it itself: make one, or with one already there, move the project to it.
  await expect(sheet.getByRole('button', { name: /^(Make a Dev Drive|Move bob-api to [A-Z]:)$/ })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^Do It with Your / })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Open Windows Settings' })).toBeVisible();
  await both(page, sheet, 'dev-drive-explainer');
  await expect(sheet.getByRole('button', { name: 'Keep Separate Copies' })).toBeInViewport();
  await expect(sheet.getByRole('button', { name: 'Work in the Main Folder' })).toBeInViewport();
  // Keep Separate Copies changes nothing: back to the settings it was opened from.
  await sheet.getByRole('button', { name: 'Keep Separate Copies' }).click();
  await expect(page.getByRole('dialog', { name: 'bob-api Settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Work in the Main Folder: tasks take turns there from now on.
  await open(false);
  await sheet.getByRole('button', { name: 'Work in the Main Folder' }).click();
  await expect(sheet).toBeHidden();
  await page.getByRole('button', { name: 'Project Settings…' }).click();
  await expect(page.getByRole('dialog', { name: 'bob-api Settings' }).getByRole('combobox', { name: 'New worktrees' })).toContainText('Turns in the main folder');
  await page.keyboard.press('Escape');
  // Do It with Your Mac (or Windows): a new chat with this computer's assistant, which does it with you; you see one line.
  await open(false);
  await sheet.getByRole('button', { name: /^Do It with Your / }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText('Set up a Dev Drive and move bob-api onto it').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Never use `clean` in diskpart')).toHaveCount(0);
  await both(page, page.locator('body'), 'dev-drive-chat');
});
