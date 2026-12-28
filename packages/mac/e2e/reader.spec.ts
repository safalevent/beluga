import { expect, test, type Locator, type Page } from './fixtures.js';

/**
 * The file reader: a file from the panel's Files opened full size takes the center (the panel
 * steps aside and comes back with Esc), scrolls, and reads Markdown the way GitHub does (outline,
 * alerts, code, math, diagrams, images, links between pages). The demo's bob-api has docs/GUIDE.md.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
const aside = (page: Page) => page.locator('aside[aria-label="Panel"]');
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const center = (page: Page) => page.getByRole('main');
/** The page a file scrolls in, across the center. */
const reading = (page: Page) => center(page).locator('[data-reader-scroll]');

async function openWorkspace(page: Page, name = 'add-auth'): Promise<void> {
  await expect(sidebar(page).getByRole('button', { name: 'bob-api' }).first()).toBeVisible();
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name, exact: true }).click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name));
}

/** Show a file in the panel's Files (opening its folder in the tree first), previewed under it. */
async function preview(page: Page, folder: string, file: string): Promise<Locator> {
  await panel(page).getByRole('tab', { name: 'Files', exact: true }).click();
  const dir = panel(page).getByRole('treeitem', { name: folder, exact: true });
  await expect(dir).toBeVisible();
  if ((await dir.getAttribute('aria-expanded')) !== 'true') await dir.click();
  await panel(page).getByRole('treeitem', { name: file, exact: true }).click();
  const region = panel(page).getByRole('region', { name: file });
  await expect(region).toBeVisible();
  return region;
}

async function openGuide(page: Page): Promise<void> {
  await openWorkspace(page);
  const region = await preview(page, 'docs', 'GUIDE.md');
  await expect(region.getByRole('heading', { name: 'bob-api guide' })).toBeVisible();
  await region.getByRole('button', { name: 'Open in full', exact: true }).click();
  await expect(center(page).getByRole('region', { name: 'GUIDE.md' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('GitHub’s Markdown: alerts, tables, task lists, footnotes, front matter, and safe HTML', async ({ page }) => {
  await openGuide(page);
  const doc = center(page).locator('[data-markdown-doc]');
  for (const kind of ['note', 'tip', 'important', 'warning', 'caution']) await expect(doc.locator(`.markdown-alert-${kind} .markdown-alert-title`)).toHaveCount(1);
  await expect(doc.locator('.markdown-alert-warning')).toContainText('Migrations run before the new code');
  await expect(doc.locator('table').first().locator('th')).toHaveText(['Path', 'What it does', 'Owner', 'Tests']);
  await expect(doc.locator('input[type="checkbox"]:checked')).toHaveCount(3);
  await expect(doc.locator('input[type="checkbox"]:not(:checked)')).toHaveCount(3);
  await expect(doc.locator('del')).toHaveText('SOAP endpoint');
  await expect(doc.getByRole('term').first()).toHaveText('title');
  await expect(doc.locator('section.footnotes li')).toContainText('before jitter');
  await expect(doc.locator('details summary').first()).toHaveText('Webhooks return 400 locally');
  await expect(doc.locator('kbd')).toHaveCount(3);
  // Clicking a footnote goes to it.
  await reading(page).evaluate((el) => el.scrollTo({ top: 0 }));
  await doc.locator('sup a').first().click();
  await expect(doc.locator('section.footnotes li').first()).toBeInViewport();
});
