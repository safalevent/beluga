import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/** The sidebar's chat filter: a two-pane menu beside the search, one sentence chip per group, rows that don't pass hidden. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

test('the menu works from the keyboard, hides the rows that fail, and a chip takes its group off', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const unfold = sidebar(page).getByRole('button', { name: "Show what's in bob-api" }).first();
  if (await unfold.isVisible()) await unfold.click();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toBeVisible();
  const button = sidebar(page).getByRole('button', { name: 'Filter chats', exact: true });
  await button.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('dialog', { name: 'Filter chats' });
  // It opens on Type; → goes to its options, ↓ moves, Space ticks.
  await expect(menu.getByRole('listbox', { name: 'Filter groups' }).getByRole('option', { name: /^Type/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowRight');
  const types = menu.getByRole('listbox', { name: 'Type' });
  const question = types.getByRole('option', { name: /^Project question/ });
  while (!(await question.evaluate((el) => el === document.activeElement))) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(question).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('option', { name: /^Type/ })).toContainText('1');
  // Typing goes to the search field.
  await page.keyboard.type('work');
  await expect(menu.getByRole('textbox', { name: 'Filter types…' })).toHaveValue('work');
  await expect(types.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(button.or(sidebar(page).getByRole('button', { name: 'Filter chats, 1 on' }))).toBeFocused();
  // A question asked in bob-api stays; its worktrees go, and so does a project with nothing left.
  await expect(sidebar(page).getByRole('button', { name: 'How do deploys work?', exact: true })).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toHaveCount(0);
  await expect(sidebar(page).getByRole('button', { name: 'landing', exact: true })).toHaveCount(0);
  const chips = sidebar(page).getByRole('group', { name: 'Filters on' });
  await expect(chips).toContainText('Type is Project question');
  // "+ Filter" opens the same menu.
  await chips.getByRole('button', { name: 'Filter', exact: true }).click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await chips.getByRole('button', { name: 'Remove the filter Type is Project question' }).click();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toBeVisible();
  await expect(chips).toHaveCount(0);
});

/** A second connection to the demo daemon from the page, for driving it. */
async function daemon<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(async (fn) => {
    const w = window as unknown as { __filter?: Promise<unknown> };
    w.__filter ??= import('/src/lib/boot.ts' as string).then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
    return new Function('c', `return (${fn})(c)`)(await w.__filter);
  }, fn) as Promise<T>;
}

test('with the categories off, a filter that is on hides Activity and Requests too', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await daemon(page, `(c) => c.api.session.setPrefs({ chatCategories: false })`);
  // Activity: a Claude Code session at work outside Beluga, in the demo's landing project.
  const cwd = await daemon<string>(page, `(c) => c.store.getState().projects.find((p) => p.name === 'landing').root`);
  const sid = '5b1e0c2a-5b4f-4c3e-9a8b-0123456789cd';
  const folder = path.join(process.env.BELUGA_CLAUDE_HOME!, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  const line = (o: unknown): string => `${JSON.stringify(o)}\n`;
  const at = new Date().toISOString();
  writeFileSync(path.join(folder, `${sid}.jsonl`), line({ type: 'user', timestamp: at, sessionId: sid, cwd, message: { role: 'user', content: 'Polish the hero' } }) + line({ type: 'assistant', timestamp: at, sessionId: sid, cwd, message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: `${cwd}/index.html` } }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } } }));
  // Requests: your agent asks bob's, and the request waits.
  await daemon(page, `async (c) => { const w = c.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.name === 'webhook-retries').id; await c.api.session.submit('ask bob to run the tests in bob-api', { channel: 'ws:' + w }); }`);
  const activity = sidebar(page).getByRole('button', { name: /^Activity/ });
  const requests = sidebar(page).getByRole('button', { name: /^Requests/ });
  await expect(activity).toBeVisible({ timeout: 30_000 });
  await expect(requests).toBeVisible({ timeout: 30_000 });
  await sidebar(page).getByRole('button', { name: 'Filter chats', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Filter chats' });
  await menu.getByRole('listbox', { name: 'Type' }).getByRole('option', { name: /^Worktree/ }).click();
  await page.keyboard.press('Escape');
  await expect(activity).toHaveCount(0);
  await expect(requests).toHaveCount(0);
  // Off again, both are back.
  await sidebar(page).getByRole('group', { name: 'Filters on' }).getByRole('button', { name: /^Remove the filter/ }).click();
  await expect(activity).toBeVisible();
  await expect(requests).toBeVisible();
});
