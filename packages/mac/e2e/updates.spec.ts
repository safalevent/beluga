import { expect, test, type Page } from './fixtures.js';

/**
 * Beluga's own updates. The browser build has no app shell (the updater lives in
 * src-tauri/src/updater.rs), so the window's update store is seeded before the page loads and
 * what the buttons ask for is read back from window.__BELUGA_UPDATE_CALLS__ (lib/updates.ts).
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const calls = (page: Page) => page.evaluate(() => window.__BELUGA_UPDATE_CALLS__ ?? []);

const READY = {
  current: '0.4.0',
  mode: 'ask',
  phase: 'ready',
  lastCheck: Date.now() - 5 * 60_000,
  available: { version: '0.5.0', date: '2026-10-18T10:00:00Z', notes: '## What’s new\n\n- **Update when idle**: Beluga updates itself while you’re away\n- Faster sidebar' },
  choice: 'quit',
  waitingOn: ['you'],
};

async function open(page: Page, seed?: object): Promise<void> {
  if (seed) await page.addInitScript((s) => void (window.__BELUGA_UPDATES__ = s as never), seed);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
}

test('a downloaded update: a pill, then a sheet with the notes and three ways to install', async ({ page }) => {
  await open(page, READY);
  const pill = sidebar(page).getByRole('button', { name: 'Beluga 0.5 is ready' });
  await expect(pill).toBeVisible();
  await pill.click();

  const sheet = page.getByRole('dialog', { name: 'Beluga 0.5 is ready' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('You have 0.4.0');
  await expect(sheet.getByLabel('What’s new')).toContainText('Beluga updates itself while you’re away');
  await expect(sheet.getByRole('heading', { name: 'What’s new' })).toBeVisible();

  // Update When Idle: the sheet closes and the pill says so.
  await sheet.getByRole('button', { name: 'Update When Idle' }).click();
  await expect(sheet).toBeHidden();
  await expect(pill).toContainText('when idle');
  expect(await calls(page)).toEqual(['update_choose {"choice":"idle"}']);

  // Opened again it says what it waits for; Restart Now installs right away.
  await pill.click();
  await expect(sheet).toContainText('Waiting for you to step away for 10 minutes.');
  await sheet.getByRole('button', { name: 'Restart Now' }).click();
  await expect(sheet.getByRole('button', { name: 'Restarting…' })).toBeDisabled();
  expect(await calls(page)).toContain('update_choose {"choice":"now"}');
});
