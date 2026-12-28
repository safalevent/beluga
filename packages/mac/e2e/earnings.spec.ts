import { expect, test, type Locator, type Page } from './fixtures.js';
import { pick } from './helpers.js';

/**
 * Earnings from Stripe, against the demo's pretend Stripe (src/core/stripe-demo.ts; no real key,
 * nothing leaves the computer): bob-api starts connected (dollars and euros), landing gets
 * connected here (with a "Lira" key: Turkish lira and rupees).
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

async function paste(field: Locator, text: string): Promise<void> {
  await field.focus();
  await field.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData('text', value);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/** The sheet from the palette, on the project you name, and its Stripe form. */
async function openStripeForm(page: Page, project: string): Promise<Locator> {
  await page.keyboard.press('ControlOrMeta+K');
  await page.keyboard.type('Connect Earnings');
  await page.keyboard.press('Enter');
  const home = page.getByRole('dialog', { name: /^Connect Earnings to/ });
  await expect(home).toBeVisible();
  await pick(home, 'Project', project);
  await expect(page.getByRole('dialog', { name: `Connect Earnings to ${project}` })).toBeVisible();
  await home.getByRole('button', { name: 'Connect Stripe' }).click();
  const sheet = page.getByRole('dialog', { name: `Connect Stripe to ${project}` });
  await expect(sheet).toBeVisible();
  return sheet;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('connecting Stripe checks the key, then the project shows its earnings; disconnecting forgets them', async ({ page }) => {
  const sheet = await openStripeForm(page, 'landing');
  await expect(sheet.getByRole('heading', { name: 'Connect Stripe to landing' })).toBeVisible();
  const key = sheet.getByLabel('Restricted key');
  const connect = sheet.getByRole('button', { name: 'Connect', exact: true });

  // Checked as you paste, before anything is sent.
  await paste(key, 'pk_live_51abcdefghijklmnopqrstu');
  await expect(sheet.getByText(/publishable key/)).toBeVisible();
  await expect(connect).toBeDisabled();

  // Stripe refuses it, or it can't read charges: said in the sheet, which stays open.
  await key.fill(['rk', 'test', 'revokedKey000000000000'].join('_'));
  await connect.click();
  await expect(sheet.getByRole('alert')).toContainText('Stripe doesn’t know this key');
  await key.fill(['rk', 'test', 'nochargesKey0000000000'].join('_'));
  await connect.click();
  await expect(sheet.getByRole('alert')).toContainText('set Charges to Read');

  // A good one: test mode said right away, then the account and the total.
  await key.fill('');
  await paste(key, ['rk', 'test', 'landingShop00000000000'].join('_'));
  await expect(sheet.getByText('Test', { exact: true })).toBeVisible();
  await expect(sheet.getByText('Pasted. Connect checks it with Stripe.')).toBeVisible();
  await connect.click();
  const done = page.getByRole('dialog', { name: 'landing earnings' });
  await expect(done).toBeVisible();
  await expect(done.getByText('Demo Shop (test)')).toBeVisible();
  await expect(done.getByText(/\$[\d,]+\.\d\d/).first()).toBeVisible();
  await done.getByRole('button', { name: 'Done' }).last().click();
  await expect(done).toBeHidden();

  // It shows in the Overview (and beside the project in the sidebar).
  await sidebar(page).getByRole('button', { name: 'Overview' }).first().click();
  const card = page.getByRole('region', { name: 'Earnings' });
  await expect(card.getByRole('button', { name: /landing/ })).toContainText(/\$\d/);
  const pills = page.locator('[data-earnings-pill]');
  await expect(pills).toHaveCount(2);

  // Disconnect, after an alert.
  await card.getByRole('button', { name: /landing/ }).click();
  await page.getByRole('dialog', { name: 'landing earnings' }).getByRole('button', { name: 'Disconnect…' }).click();
  const alert = page.getByRole('alertdialog', { name: 'Disconnect Stripe from landing?' });
  await alert.getByRole('button', { name: 'Disconnect' }).click();
  await expect(alert).toBeHidden();
  await expect(card.getByRole('button', { name: /landing/ })).toBeHidden();
  await expect(pills).toHaveCount(1);
});
