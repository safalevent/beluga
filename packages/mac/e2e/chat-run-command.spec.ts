import { expect, test, type Page } from './fixtures.js';
import { termText } from './helpers.js';

/**
 * Run on a shell code block in the chat (BLG-968): the terminal opens where ⌘J keeps it (the
 * right panel, or the bottom drawer) and the command runs in its shell, there to watch.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const shot = (name: string): string => `../../.beluga/scratch/${name}.png`;

async function openWorkspace(page: Page): Promise<void> {
  await page.goto('/');
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  await expect(sidebar(page).getByRole('button', { name: 'bob-api' }).first()).toBeVisible();
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', /add-auth/);
}

async function sendBlock(page: Page, lang: string, body: string): Promise<void> {
  await composer(page).fill(`Try this:\n\n\`\`\`${lang}\n${body}\n\`\`\``);
  await composer(page).press('Enter');
}

test('Run on a shell block opens the terminal in the right panel and runs it there', async ({ page }) => {
  await openWorkspace(page);
  await sendBlock(page, 'bash', '# a note, left out\necho run-$((6*7))');
  const block = page.locator('pre', { hasText: 'echo run-' }).last().locator('..');
  await block.hover({ position: { x: 8, y: 8 } });
  const run = block.locator('..').getByRole('button', { name: 'Run in the terminal' }).last();
  await expect(run).toBeVisible();
  await run.hover();
  await page.waitForTimeout(250);
  await page.screenshot({ path: shot('01-run-button') });
  await run.click();
  const term = page.getByRole('complementary', { name: 'Panel' }).getByRole('region', { name: 'Terminal' });
  await expect(term).toBeVisible();
  await expect.poll(() => termText(term), { timeout: 15_000 }).toContain('run-42');
  // The keyboard goes to the terminal: to answer what the command asks, or stop it.
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
  await page.screenshot({ path: shot('02-ran-in-panel') });

  // Already open: the next Run types into the same terminal.
  await sendBlock(page, 'sh', '$ echo again-$((7*6))');
  const again = page.locator('pre', { hasText: 'echo again-' }).last().locator('..');
  await again.hover({ position: { x: 8, y: 8 } });
  await again.locator('..').getByRole('button', { name: 'Run in the terminal' }).last().click();
  await expect.poll(() => termText(term), { timeout: 15_000 }).toContain('again-42');
});
