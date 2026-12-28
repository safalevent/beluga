import { expect, test, type Page } from './fixtures.js';

/**
 * Full Autopilot (BLG-981) and who plans, builds and checks a plan (BLG-982). In a chat, the mode
 * menu turns on Full Autopilot and the demo's stand-in (src/agent/mock.ts) approves the plan Plan
 * First proposes, saying so in the chat. New Plan says its agents as one sentence, split by Mix
 * Agents, and Autopilot's "Never wait for me" is Full Autopilot. Screenshots, light and dark, go to
 * .beluga/scratch/autopilot/.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();
const menu = (page: Page) => page.getByRole('menu').last();
const shot = (name: string): string => `../../.beluga/scratch/autopilot/${name}`;

async function both(page: Page, name: string, target: () => ReturnType<Page['locator']>): Promise<void> {
  await page.waitForTimeout(300);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(150);
    await target().screenshot({ path: shot(`${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('a chat on Full Autopilot: the stand-in approves the plan and says why; one click turns it off', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await composer(page).press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Mode: Plan First' })).toBeVisible();

  // The mode menu has it, under the modes, as a switch (BLG-1023): it flips in place and the menu stays open.
  await page.getByRole('button', { name: 'Mode: Plan First' }).click();
  const item = menu(page).getByRole('menuitemcheckbox', { name: /Full Autopilot/ });
  await expect(item).toHaveAttribute('aria-checked', 'false');
  await both(page, '01-mode-menu', () => page.locator('main'));
  await item.click();
  await expect(item).toHaveAttribute('aria-checked', 'true');
  await both(page, '01b-switch-on', () => page.locator('main'));
  await page.keyboard.press('Escape');
  const chip = page.getByRole('button', { name: 'Turn off Full Autopilot' });
  await expect(chip).toBeVisible();

  await composer(page).fill('Add login to the API');
  await composer(page).press('Enter');
  // Nobody clicks Approve: the stand-in does, and the chat says what it chose and why.
  await expect(page.getByText(/Autopilot approved the plan for you\. Why:/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Approve plan' })).toHaveCount(0);
  await expect(page.getByText(/27 tests/)).toBeVisible({ timeout: 30_000 });
  await both(page, '02-chat-answered', () => page.locator('main'));

  // Off again: what the agent asks next waits for you.
  await chip.click();
  await expect(chip).toHaveCount(0);
  await page.getByRole('button', { name: /^Mode: / }).click();
  await expect(menu(page).getByRole('menuitemcheckbox', { name: /Full Autopilot/ })).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
});
