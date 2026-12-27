import { expect, test, type Page } from './fixtures.js';

/**
 * In a chat on a factory (BLG-1529), against the demo's build-box: Theo's Claimed add-auth is
 * watch-only with Knock; his Open webhook-retries takes a message; your own chat switches to Private;
 * the model selector lists models under your sign-in and the factory's own, and its local model.
 * Items open from the factory's group in the sidebar, Others' opened (BLG-1629).
 */

test.describe.configure({ mode: 'serial' });

const shot = (name: string): string => `../../.beluga/scratch/factory-item/${name}.png`;
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)');

async function joinAndOpen(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  await page.getByRole('button', { name: 'Add a Computer…' }).click();
  await page.getByRole('button', { name: 'More ways to add a computer' }).click();
  await page.getByRole('menuitem', { name: 'Join a Factory…' }).click();
  await page.getByLabel('The factory’s link or code').fill('BUILDBOX2468');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.keyboard.press('Escape');
  // Others' under the factory's group in Factories (BLG-1629): every factory row in sight.
  await sidebar(page).locator('[data-factory-others]').first().click();
}

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

async function openItem(page: Page, title: string): Promise<void> {
  await sidebar(page).locator('[data-factory-row]').getByText(title, { exact: true }).first().click();
  await expect(page.locator('[data-factory-owner]')).toBeVisible({ timeout: 20_000 });
}

test('Knock, an open chat, Private and the model selector’s accounts', async ({ page }) => {
  test.setTimeout(120_000);
  await joinAndOpen(page);

  // Theo's Claimed worktree: watch-only, Knock.
  await openItem(page, 'add-auth');
  await expect(page.locator('[data-factory-owner]')).toContainText('Theo’s on build-box');
  const strip = page.getByRole('status', { name: 'Theo’s: you can see it' });
  await expect(strip).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  await page.screenshot({ path: shot('01-claimed-watch-only') });
  await strip.getByRole('button', { name: 'Knock' }).click();
  await expect(strip.getByRole('button', { name: 'Knocked' })).toBeDisabled();

  // Theo's Open worktree: the box works.
  await openItem(page, 'webhook-retries');
  await expect(page.locator('[data-factory-owner]')).toContainText('People can edit');
  // His model and account above; yours in the box; Copy in the chat's •••, never Continue On.
  await expect(page.locator('[data-owner-runs]')).toContainText('Opus on their own Claude account');
  await expect(page.getByRole('button', { name: 'Agent, model and effort' }).first()).toContainText('Sonnet');
  await page.screenshot({ path: shot('02-someone-elses') });
  await page.locator('[data-factory-owner]').getByRole('button', { name: /^Who can see and edit it/ }).click();
  await expect(page.getByText('People can edit Theo’s chat')).toBeVisible();
  await page.screenshot({ path: shot('02-permissions') });
  await page.keyboard.press('Escape');
  await page.locator('[data-tool="more"]').click();
  await expect(page.getByRole('menuitem', { name: /^Copy to This/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Continue On' })).toHaveCount(0);
  await page.screenshot({ path: shot('02-copy') });
  await page.keyboard.press('Escape');
  // The line that says where it runs is there until the first message.
  const place = page.getByRole('status', { name: 'Runs on build-box' });
  await expect(place).toBeVisible();
  await composer(page).fill('Can I help with the retry tests?');
  const boxAt = async (): Promise<number> => Math.round((await page.getByRole('button', { name: 'Agent, model and effort' }).first().boundingBox())!.y);
  const before = await boxAt();
  await composer(page).press('Enter');
  await expect(page.getByRole('main').getByText('Can I help with the retry tests?').first()).toBeVisible();
  await expect(place).toHaveCount(0);
  // The keys' line comes with the working agent, in room that was there: the box stays where it is.
  await expect(page.getByText('ask on the side')).toBeVisible();
  expect(await boxAt()).toBe(before);
  await page.screenshot({ path: shot('02-place-line-gone') });

  // The model selector: models under Mine and build-box's own; its local model under On build-box. No Runs With chip.
  await expect(page.locator('[data-runs-with]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Agent, model and effort' }).first().click();
  await expect(page.locator('[data-account="mine:claude"]')).toBeVisible();
  await expect(page.locator('[data-account="factory:runner-claude"]')).toBeVisible();
  await page.getByRole('tab', { name: 'On build-box' }).click();
  await expect(page.locator('[data-factory-local]')).toContainText('qwen3-coder:30b');
  await page.screenshot({ path: shot('02-model-accounts') });
  await page.keyboard.press('Escape');

  // Your own chat: Private.
  await openItem(page, 'How do deploys work?');
  const own = page.locator('[data-factory-owner]');
  await expect(own).toContainText('Yours on build-box');
  // One button with its access now; its menu has two permissions: seeing off is Private (BLG-1767).
  const priv = page.getByRole('menuitem', { name: /^People can see it/ }).or(page.getByRole('menuitemcheckbox', { name: /^People can see it/ }));
  // The strip draws again as the factory's view refreshes: open the menu until it stays.
  await expect(async () => {
    if (!(await priv.isVisible())) await own.getByRole('button', { name: /^Who can see and edit it: People can edit/ }).click();
    await expect(priv).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await priv.click();
  await expect(own.getByRole('button', { name: /^Who can see and edit it: Private/ })).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: shot('03-own-private') });

  // It runs on build-box's own local model, which no other computer has.
  const agent = page.getByRole('button', { name: 'Agent, model and effort' }).first();
  await agent.click();
  await page.getByRole('tab', { name: 'On build-box' }).click();
  await page.getByRole('radio', { name: /qwen3-coder:30b/ }).click();
  await expect(agent).toContainText('qwen3-coder:30b');

  // Its place chip in the box is Continue On ▸ (BLG-1694): from there, This Mac.
  const chip = page.locator('main button[data-runs-on]');
  await chip.click();
  const menu = page.getByRole('menu');
  await expect(menu.locator('[data-checked]')).toContainText('build-box');
  await page.screenshot({ path: shot('04-place-chip') });
  await menu.getByRole('menuitem').nth(1).click();
  // The pick moves nothing (BLG-1721): it waits for the next message, and can be undone.
  await expect(page.getByText('with your next message', { exact: true })).toBeVisible();
  await page.screenshot({ path: shot('04-place-picked') });
  await page.getByRole('button', { name: 'Stay on build-box' }).click();
  await expect(page.getByText('with your next message', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('main').getByText(/Continued here from build-box/)).toHaveCount(0);
  await chip.click();
  await menu.getByRole('menuitem').nth(1).click();
  await page.locator('textarea:not(.xterm-helper-textarea)').fill('and rollbacks?');
  // Its model isn't on This Mac: the message waits for an agent you pick, never sent to your own Claude by itself.
  await expect(agent).toContainText('Pick an agent');
  await page.keyboard.press('Enter');
  // A dialog asks which one (#983); Cancel leaves the message in the box.
  const ask = page.getByRole('alertdialog', { name: /qwen3-coder:30b isn’t on This/ });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(composer(page)).toHaveValue('and rollbacks?');
  // The agents are This Mac's now, and one can be picked.
  await agent.click();
  await expect(page.getByRole('tab', { name: 'On build-box' })).toHaveCount(0);
  await page.screenshot({ path: shot('04-pick-an-agent') });
  await page.getByRole('tab', { name: 'Claude' }).click();
  await page.getByRole('radio', { name: /Opus/ }).first().click();
  await page.keyboard.press('Escape');
  await expect(agent).toContainText('Opus');
  await page.screenshot({ path: shot('04-agent-picked') });
  await composer(page).focus();
  // Straight from its page there to its page here (BLG-1726): the factory's Overview never shows in between.
  await page.evaluate(() => {
    const w = window as unknown as { boxGone?: string };
    new MutationObserver(() => {
      if (!document.querySelector('main textarea:not(.xterm-helper-textarea)')) w.boxGone ??= document.querySelector('main')?.innerText ?? 'no page';
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press('Enter');
  // It goes on there as a chat of This Mac's, all it said with it, and its chip offers the factory with Runs With.
  await expect(page.getByRole('main').getByText(/Continued here from build-box/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('main').getByText('and rollbacks?')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { boxGone?: string }).boxGone ?? '')).toBe('');
  await page.locator('main').getByRole('button', { name: /^Runs on This/ }).click();
  await page.getByRole('menuitem', { name: /^build-box/ }).first().hover();
  await expect(page.getByRole('menuitem', { name: /My Claude/ })).toBeVisible();
  await page.screenshot({ path: shot('05-place-chip-here') });
});
