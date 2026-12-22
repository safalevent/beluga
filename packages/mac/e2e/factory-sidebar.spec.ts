import { expect, test, type Page } from './fixtures.js';

/**
 * A factory's work in the sidebar (BLG-1587, BLG-1629), against the demo's factory scene: after
 * joining build-box, it has a group under Factories with yours and others' folded. With Show Factory
 * Work With My Own on, your chats and worktrees there also sit in Chats and under their projects with the
 * factory's mark; Everyone's adds the others' with their avatar and a hand or a lock; the filter
 * narrows to one place or person, and Group By regroups the same rows. No factory page with tabs.
 */

test.use({ demoScene: 'factory' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-sidebar/${name}.png`;

async function join(page: Page): Promise<void> {
  // One demo daemon per file: a later test in it is already in build-box.
  if (await sidebar(page).locator('[data-factory-head]').first().waitFor({ timeout: 5_000 }).then(() => true, () => false)) return;
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
}

async function pick(page: Page, group: string, option: string): Promise<void> {
  await page.getByRole('button', { name: /^Filter chats/ }).click();
  const menu = page.getByRole('dialog', { name: 'Filter chats' });
  await menu.getByRole('option', { name: new RegExp(`^${group}`) }).click();
  await menu.getByRole('listbox', { name: group }).getByRole('option', { name: option, exact: true }).click();
  await page.keyboard.press('Escape');
}

test('a factory in its own Factories section: yours, then others’ folded, never under friends, light and dark', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  const side = sidebar(page);
  const group = side.locator('[data-factory-group]');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // Mine by default: yours there, no one else's. Outside the group only your project work there shows,
    // under its project with the factory's mark (project-work-both-places, BLG-1638); its chats outside a project don't.
    await expect(group.locator('[data-factory-row]').first()).toBeVisible({ timeout: 30_000 });
    await expect(group.locator('[data-factory-row] [data-owner]')).toHaveCount(0);
    const outside = side.locator('[data-factory-row]:not([data-factory-group] [data-factory-row])');
    for (const row of await outside.all()) await expect(row.locator('[data-factory-chip]')).toBeVisible();
    await page.screenshot({ path: shot(`10-section-mine-${scheme}`) });
    // The group row's online dot sits on the row's centre line, with and without the ••• of hover.
    const head = side.locator('[data-factory-head]').first();
    const centre = async (sel: string): Promise<number> => {
      const b = (await head.locator(sel).first().boundingBox())!;
      return b.y + b.height / 2;
    };
    const rowBox = (await head.boundingBox())!;
    expect(Math.abs((await centre('[data-factory-presence] [role="img"]')) - (rowBox.y + rowBox.height / 2))).toBeLessThanOrEqual(1);
    await head.screenshot({ path: shot(`12-head-rest-${scheme}`) });
    await head.hover();
    await expect(head.getByRole('button', { name: /^More for / })).toBeVisible();
    expect(Math.abs((await centre('[data-factory-presence] [role="img"]')) - (await centre('button[aria-label^="More for"]')))).toBeLessThanOrEqual(1);
    await head.screenshot({ path: shot(`13-head-hover-${scheme}`) });
    await page.mouse.move(0, 0);
    // Your project chat on the factory: under bob-api with the factory's mark, and in the factory's group.
    if (scheme === 'light') await side.getByRole('button', { name: `Show what's in bob-api`, exact: true }).first().click();
    await expect(outside.filter({ hasText: 'How do deploys work?' })).toBeVisible();
    await expect(group.locator('[data-factory-row]').filter({ hasText: 'How do deploys work?' })).toBeVisible();
    await page.screenshot({ path: shot(`14-project-chat-on-factory-${scheme}`) });
    // Others': folded with a count, then the others' with their avatars.
    const others = side.locator('[data-factory-others]');
    await expect(others).toHaveAttribute('aria-expanded', 'false');
    await others.click();
    await expect(group.locator('[data-factory-row] [data-owner]').first()).toBeVisible();
    await page.screenshot({ path: shot(`11-section-others-${scheme}`) });
    await others.click();
  }
});

/** Show factory work with my own (BLG-1629): on, a factory's rows are in your own lists too, as before. */
test('with the setting on, a factory’s chats and worktrees in your own lists, filtered and grouped, light and dark', async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => {
    const key = 'beluga.prefs.v1';
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
    localStorage.setItem(key, JSON.stringify({ ...saved, factoryWorkWithMine: true }));
  });
  await page.goto('/');
  await join(page);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const side = sidebar(page);
    const rows = side.locator('[data-factory-row]');
    // Unfold the projects: a factory's worktrees sit under them as a computer's do.
    if (scheme === 'light') for (const name of ['bob-api', 'landing']) await side.getByRole('button', { name: `Show what's in ${name}`, exact: true }).first().click();

    // Mine: only yours there, with the factory's mark; nobody else's.
    await expect(rows.first()).toBeVisible({ timeout: 30_000 });
    await expect(side.locator('[data-factory-row] [data-owner]')).toHaveCount(0);
    await expect(side.locator('[data-factory-chip]').first()).toBeVisible();
    await expect(side.locator('[data-factory-side]')).toHaveCount(0);
    await page.screenshot({ path: shot(`01-mine-${scheme}`) });

    // Everyone's: the others' join, with their avatar; Claimed is a hand, Private a lock.
    await pick(page, 'Whose', 'Everyone’s');
    await expect(side.locator('[data-factory-row] [data-owner]').first()).toBeVisible();
    await expect(side.locator('[data-access="claimed"]').first()).toBeVisible();
    await expect(side.locator('[data-access="private"]').first()).toBeVisible();
    await page.screenshot({ path: shot(`02-everyone-${scheme}`) });

    // One place: build-box only, none of This Mac's own rows.
    await pick(page, 'Place', 'build-box');
    await expect(side.locator('[data-place-chip="place"]')).toBeVisible();
    await expect(side.locator('[data-machine-row]').filter({ hasNot: page.locator('[data-factory-chip]') })).toHaveCount(0);
    await page.screenshot({ path: shot(`03-place-${scheme}`) });

    // Group By place, then person: the same rows under a header each.
    await pick(page, 'Place', 'Anywhere');
    await pick(page, 'Group By', 'Place');
    await expect(side.locator('[data-group-by="place"]').first()).toBeVisible();
    await page.screenshot({ path: shot(`04-by-place-${scheme}`) });
    await pick(page, 'Group By', 'Person');
    await expect(side.locator('[data-group-by="person"]').nth(1)).toBeVisible();
    await page.screenshot({ path: shot(`05-by-person-${scheme}`) });

    // The menu itself.
    await page.getByRole('button', { name: /^Filter chats/ }).click();
    await page.getByRole('dialog', { name: 'Filter chats' }).getByRole('option', { name: /^Whose/ }).click();
    await page.screenshot({ path: shot(`06-filter-menu-${scheme}`) });
    await page.keyboard.press('Escape');

    // Work lists the factory's plan with the same marks.
    await pick(page, 'Group By', 'Nothing');
    await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
    await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Plans' }).click();
    await expect(page.locator('main [data-factory-row]').first()).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: shot(`07-work-${scheme}`) });
    await sidebar(page).getByRole('button', { name: /^Chats(,|$)/ }).last().click();
    await pick(page, 'Whose', 'Mine');
  }
});

/** One job is one row: a chat with the worktree it works in under it, wherever it shows, and every way in opens the chat. */
test('a factory chat has its worktree under it, and the worktree opens the chat from the group, its project and search', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  const side = sidebar(page);
  const group = side.locator('[data-factory-group]');
  const job = group.locator('[data-factory-row][data-kind="chat"]').filter({ hasText: 'Tidy the landing docs' });
  const under = group.getByRole('group', { name: 'Worktrees of Tidy the landing docs' }).locator('[data-factory-row]');
  await expect(job).toHaveCount(1);
  await expect(job.locator('[data-works-in="landing"]')).toBeVisible();
  await expect(under).toHaveCount(1);
  await expect(group.locator('[data-factory-row]').filter({ hasText: 'tidy-landing-docs' })).toHaveCount(1);

  const pane = page.locator('[data-machine-pane]');
  const opensChat = async (): Promise<void> => {
    await expect(pane.getByText('Make a small wording fix in the landing docs.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Tell your agent what to do here')).toHaveCount(0);
    await expect(job).toHaveClass(/selected/);
  };
  const leave = (): Promise<void> => group.locator('[data-factory-row]').filter({ hasText: 'How do deploys work?' }).click();
  await under.click();
  await opensChat();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: shot(`20-one-job-${scheme}`) });
  }

  // Under its project: the same chat, with its worktree there.
  await leave();
  await side.getByRole('button', { name: `Show what's in landing`, exact: true }).first().click();
  const copy = side.locator('[data-factory-row]:not([data-factory-group] [data-factory-row])');
  await expect(copy.filter({ hasText: 'Tidy the landing docs' })).toHaveCount(1);
  await copy.filter({ hasText: 'tidy-landing-docs' }).click();
  await opensChat();
  await page.screenshot({ path: shot('21-one-job-under-its-project') });

  // Search, on this Mac's own copy of the job (the demo's daemon plays both): the worktree opens the chat here too.
  await side.getByRole('textbox', { name: 'Search chats and messages' }).fill('tidy-landing');
  await page.getByRole('option', { name: /^tidy-landing-docs/ }).first().click();
  await expect(pane).toHaveCount(0);
  await expect(page.locator('textarea:not(.xterm-helper-textarea)')).toHaveAttribute('placeholder', /Tidy the landing docs/);
  const clear = side.getByRole('button', { name: 'Clear search' });
  if (await clear.isVisible()) await clear.click();

  // Folded, the worktree goes and its count stays.
  await job.getByRole('button', { name: 'Fold the worktrees of Tidy the landing docs' }).click();
  await expect(under).toHaveCount(0);
  await expect(job).toHaveAttribute('aria-expanded', 'false');
});

test('the Worktrees page lists a factory’s worktrees: whose each is, and only yours to act on', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  await sidebar(page).getByRole('button', { name: /^Worktrees/ }).first().click({ timeout: 15_000 });
  const place = page.locator('[data-worktrees-place]');
  await expect(place).toHaveAttribute('data-worktrees-place', 'here');
  await place.click();
  await page.getByRole('menuitem', { name: /^build-box/ }).first().click();
  await expect(place).toHaveText(/build-box/, { timeout: 30_000 });
  const grid = page.getByRole('grid', { name: 'Worktrees' });
  await expect(grid.getByRole('columnheader', { name: 'Whose' })).toBeVisible();
  await expect(grid.getByRole('row').nth(1)).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot(`30-worktrees-on-factory-${scheme}`) });
  }
  await place.click();
  await page.screenshot({ path: shot('31-place-menu') });
  await page.getByRole('menuitem').first().click();
  await expect(place).toHaveAttribute('data-worktrees-place', 'here');
  await expect(grid.getByRole('columnheader', { name: 'Made by' })).toBeVisible();
});
