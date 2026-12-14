import { copyFileSync } from 'node:fs';
import { expect, test, type Page } from './fixtures.js';

/**
 * A video of a starter button sending its prompt, for a pull request's GIF: the message writes
 * in (chat/write-in.ts) instead of popping up. Only with GIF set to a file:
 *   GIF=/tmp/write-in.webm npm run e2e -- e2e/write-in-gif.spec.ts
 */

test.skip(!process.env.GIF, 'records a video for a GIF');
test.use({ video: { mode: 'on', size: { width: 1440, height: 900 } } });

async function daemon<T>(page: Page, fn: string, arg: unknown): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const w = window as unknown as { __gif?: Promise<unknown> };
      w.__gif ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
      const c = await w.__gif;
      return new Function('c', 'arg', `return (${fn})(c, arg)`)(c, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

const LONG = Array.from({ length: 14 }, (_, i) =>
  `Step ${i + 1}: read the module that handles this part of the request, list what it depends on, note anything that looks fragile or untested, and suggest one small change that would make it easier to follow.`,
).join('\n\n');

test('a long prompt writes in where you can see it', async ({ page }) => {
  test.skip(process.env.GIF_LONG !== '1', 'the long one, with GIF_LONG=1');
  test.setTimeout(60_000);
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar).toBeVisible();
  const project = await daemon<string>(page, `(c) => c.store.getState().projects.find((p) => p.name === 'bob-api').id`, null);
  await daemon(page, `(c, { project }) => c.api.workspaces.newChat(project, 'Review plan')`, { project });
  const show = sidebar.getByRole('button', { name: /^Show what's in bob-api/ }).first();
  if (await show.isVisible()) await show.click();
  await sidebar.locator('[data-chat-id]').filter({ has: page.getByText('Review plan', { exact: true }) }).click();
  await expect(page.getByRole('button', { name: 'Explain This Project' })).toBeVisible();
  await page.waitForTimeout(1200);
  await daemon(page, `(c, { text }) => c.api.session.submit(text, { channel: 'ws:' + c.store.getState().view.id })`, { text: LONG });
  await page.waitForTimeout(2500);
  await page.close();
  copyFileSync(await page.video()!.path(), process.env.GIF!);
});

test('a starter button writes its prompt in', async ({ page }) => {
  test.skip(process.env.GIF_LONG === '1', 'the short one');
  test.setTimeout(60_000);
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar).toBeVisible();
  const project = await daemon<string>(page, `(c) => c.store.getState().projects.find((p) => p.name === 'bob-api').id`, null);
  await daemon(page, `(c, { project }) => c.api.workspaces.newChat(project, 'Tour the code')`, { project });
  const show = sidebar.getByRole('button', { name: /^Show what's in bob-api/ }).first();
  if (await show.isVisible()) await show.click();
  await sidebar.locator('[data-chat-id]').filter({ has: page.getByText('Tour the code', { exact: true }) }).click();
  const starter = page.getByRole('button', { name: 'Explain This Project' });
  await expect(starter).toBeVisible();
  await page.waitForTimeout(1200);
  await starter.click();
  await page.waitForTimeout(2500);
  await page.close();
  copyFileSync((await page.video()!.path()), process.env.GIF!);
});
