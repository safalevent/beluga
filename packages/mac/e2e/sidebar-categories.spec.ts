import { expect, test, type Locator, type Page } from './fixtures.js';

/**
 * Sidebar categories: with the setting on, each chat is in Inbox, Working, Later or Settled, and
 * you move it from its row. With it off, the sidebar is as it was.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea):not([aria-label="Plan name"]):not([aria-label="Message your agent about the plan"])');
const list = (page: Page, title: string): Locator => sidebar(page).getByRole('region', { name: title, exact: true });
const inList = (page: Page, title: string, name: string): Locator => list(page, title).getByRole('button', { name: new RegExp(`^${name} ·`) });

async function setCategories(page: Page, on: boolean): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Appearance' }).click();
  await page.getByRole('tab', { name: 'Layout', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Sidebar categories' });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
  await page.keyboard.press('Escape');
}

async function openFromInbox(page: Page, name: string): Promise<void> {
  await inList(page, 'Inbox', name).click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: /^(Projects|Chats)/ }).first()).toBeVisible();
});

test.describe('with the setting on', () => {
  test.beforeEach(async ({ page }) => {
    await setCategories(page, true);
    await expect(list(page, 'Inbox')).toBeVisible();
  });

  test('a running chat moves to Working, and back to Inbox when its turn ends', async ({ page }) => {
    test.setTimeout(90_000);
    await openFromInbox(page, 'add-auth');
    await composer(page).fill('Take a deep dive into the webhooks, take your time');
    await composer(page).press('Enter');
    // You are in it: it shows in Working however that list is folded.
    await expect(inList(page, 'Working', 'add-auth')).toBeVisible({ timeout: 10_000 });
    await expect(inList(page, 'Working', 'add-auth').locator('[data-status="working"]')).toContainText('Working');
    // Working has no Settle: only Remind Me Later.
    await inList(page, 'Working', 'add-auth').hover();
    await expect(page.getByRole('button', { name: 'Remind me later about add-auth' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Settle add-auth' })).toHaveCount(0);
    await inList(page, 'Working', 'add-auth').click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: /^Settle/ })).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await expect(inList(page, 'Inbox', 'add-auth')).toBeVisible({ timeout: 45_000 });
  });

});
