import { expect, test, type Page } from './fixtures.js';
import { showChats } from './helpers.js';

/** A word picked before a chat has started is kept as that chat's own key (BLG-1737): on the project's page and on a new chat's. */

const card = (page: Page) => page.locator('[data-key-card]');
const SECRET = 'testSECRET-4821';

async function daemon<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(async (fn) => {
    const w = window as unknown as { __kb?: Promise<unknown> };
    w.__kb ??= import('/src/lib/boot.ts' as string).then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
    return new Function('c', `return (${fn})(c)`)(await w.__kb);
  }, fn) as Promise<T>;
}

/** Write it, pick the secret, keep it with the pill, and start the chat: the chat has the key, the project doesn't. */
async function keepAndStart(page: Page, box: ReturnType<Page['locator']>, name: string): Promise<void> {
  await box.fill(`Read ${SECRET} please`);
  await box.evaluate((el: HTMLTextAreaElement, word) => {
    el.focus();
    el.setSelectionRange(el.value.indexOf(word), el.value.indexOf(word) + word.length);
  }, SECRET);
  await page.locator('[data-key-pick]').click();
  await expect(card(page)).toContainText('Kept for this chat only');
  await card(page).getByRole('textbox').fill(name);
  await page.screenshot({ path: `../../.beluga/scratch/key-before-chat-${name}.png` });
  await card(page).locator('[data-key-keep]').click();
  await expect(box).toHaveValue(`Read $${name} please`);
  await expect(page.locator('[data-chat-keys]')).toHaveText('1 key');
  await box.press('Enter');
  await expect.poll(() => daemon<string[]>(page, `(c) => Object.values(c.store.getState().envKeys.worktrees ?? {}).flat()`)).toContain(name);
  await expect(page.locator(`[data-key-ref="${name}"]`).first()).toBeVisible();
  expect(await daemon<string[]>(page, `(c) => Object.values(c.store.getState().envKeys.projects).flatMap((p) => p.keys).concat(c.store.getState().envKeys.global)`)).not.toContain(name);
}

test('on the project’s page', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).waitFor();
  await showChats(page);
  await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'bob-api', exact: true }).and(page.locator('[aria-expanded]')).first().click();
  await keepAndStart(page, page.getByRole('textbox', { name: 'Question about bob-api' }), 'HOME_TEST');
});

test('on a new chat’s page', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).waitFor();
  await page.keyboard.press('ControlOrMeta+n');
  await keepAndStart(page, page.locator('textarea[data-composer]'), 'DRAFT_TEST');
});
