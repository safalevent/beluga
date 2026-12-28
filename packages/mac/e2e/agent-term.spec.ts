import { expect, test, type Page } from './fixtures.js';

/**
 * The terminal view (BLG-534, BLG-535, BLG-536): a conversation shown as its agent's own terminal
 * (the demo's stand-in for Claude Code), its graph and table as links that open beside it, its
 * turns back in the chat, shells split beside it, and Take over giving the conversation back.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const modes = (page: Page) => page.getByRole('tablist', { name: 'Show the conversation as' });

async function openWorkspace(page: Page, name: string): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name, exact: true }).click();
  // Open: its header names it (with the terminal view on, it may open as the terminal, with no message box).
  await expect(page.getByRole('main').getByText(name, { exact: true }).first()).toBeVisible();
}

/** What a terminal shows, as text (its buffer, read through the dev build's hook). */
const screen = (page: Page, key: RegExp) =>
  page.evaluate((src) => {
    const terms = (window as unknown as { __belugaTerms?: Record<string, { buffer: { active: { length: number; getLine: (y: number) => { translateToString: (t: boolean) => string } | undefined } } }> }).__belugaTerms ?? {};
    const re = new RegExp(src);
    const entry = Object.entries(terms).find(([k]) => re.test(k));
    if (!entry) return '';
    const buf = entry[1].buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < buf.length; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? '');
    return lines.join('\n');
  }, key.source);

/** The terminal view is something you turn on (Settings › Terminal): these tests have it on. */
async function viewOn(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('beluga.prefs.v1', JSON.stringify({ ...JSON.parse(localStorage.getItem('beluga.prefs.v1') ?? '{}'), termView: true })));
}

async function typeInTerminal(page: Page, text: string): Promise<void> {
  await page.locator('[data-pane="agent"] .xterm').click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

test('a conversation as its agent’s terminal: links open visuals beside it, and the chat keeps up', async ({ page }) => {
  test.setTimeout(120_000);
  await viewOn(page);
  await page.goto('/');
  await openWorkspace(page, 'webhook-retries');
  await expect(page.getByRole('button', { name: 'Stop Claude' })).toHaveCount(0, { timeout: 90_000 });

  await modes(page).getByRole('tab', { name: 'Terminal' }).click();
  await expect(page.locator('[data-pane="agent"] .xterm')).toBeVisible();
  await expect.poll(() => screen(page, /:agent$/), { timeout: 20_000 }).toContain('Claude Code');
  // It sits at the bottom, as a chat does: the screen is moved down while its lines don't fill it.
  await expect(page.locator('[data-pane="agent"] .xterm')).toHaveCSS('transform', /^matrix\(1, 0, 0, 1, 0, [1-9]/);

  // A graph: its link is drawn over the token, and opens the real graph beside the terminal.
  await typeInTerminal(page, 'map how a payment flows');
  const chip = page.locator('[data-visual]').filter({ hasText: 'How a payment goes through' });
  await expect(chip).toBeVisible({ timeout: 15_000 });
  await expect(chip).toContainText('Open');
  await chip.dispatchEvent('mousedown', { button: 0 });
  const panel = page.getByRole('region', { name: 'Visuals' });
  await expect(panel.getByRole('figure', { name: 'Graph: How a payment goes through' })).toBeVisible();
  await page.screenshot({ path: '../../.beluga/scratch/terminal-real/01-graph-beside.png' });

  // A table: ⌘↩ opens the newest visual, a tab of its own.
  await typeInTerminal(page, 'show the customers table');
  await expect(page.locator('[data-visual]').filter({ hasText: 'Customers by revenue' })).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(panel.getByRole('tab', { name: 'Customers by revenue' })).toHaveAttribute('aria-selected', 'true');
  // The live table, as the chat draws it: its controls work without the agent.
  await expect(panel.getByRole('figure', { name: 'Table: Customers by revenue' })).toBeVisible();
  await expect(panel.getByRole('cell', { name: 'Globex' })).toBeVisible();
  await panel.getByRole('radio', { name: 'Top 5' }).click();
  await expect(panel.getByRole('table').getByRole('row')).toHaveCount(6);
  await page.screenshot({ path: '../../.beluga/scratch/terminal-real/02-table-beside.png' });
  await panel.getByRole('button', { name: 'Close the Panel' }).click();
  await expect(panel).toHaveCount(0);

  // Both: the chat beside the terminal has the terminal's turns, drawn; the terminal drives.
  await modes(page).getByRole('tab', { name: 'Both' }).click();
  await expect(page.getByText('map how a payment flows').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('figure', { name: 'Graph: How a payment goes through' }).first()).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'terminal is driving this conversation' })).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  await page.screenshot({ path: '../../.beluga/scratch/terminal-real/03-both.png' });

  // Take over: the chat has the conversation again, and its message box.
  await page.getByRole('button', { name: 'Take Over' }).click();
  await expect(composer(page)).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'terminal is driving' })).toHaveCount(0);
  await modes(page).getByRole('tab', { name: 'Chat' }).click();
  await expect(page.getByText('show the customers table').first()).toBeVisible();
});
