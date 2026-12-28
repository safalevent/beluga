import { expect, test, type Page } from './fixtures.js';

/**
 * A project's environment, from the project itself (BLG-369): its main folder's .env shows under its
 * own variables, typing over one sets it in Beluga, and a worktree that changed its .env is asked
 * about on the project's page (Copy to Main Folder, or Keep Here).
 */

/** A second connection to the demo daemon from the page (the app's own boot code), for driving it. */
async function daemon<T>(page: Page, fn: string, arg: unknown): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const w = window as unknown as { __envDaemon?: Promise<unknown> };
      w.__envDaemon ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
      const c = await w.__envDaemon;
      return new Function('c', 'arg', `return (${fn})(c, arg)`)(c, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

test('a worktree’s new key goes to the main folder on its own; a changed value is asked about and saved in Beluga', async ({ page }) => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const path = await import('node:path');
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar.getByRole('button', { name: 'bob-api' }).first()).toBeVisible();
  const { root, projectId } = await daemon<{ root: string; projectId: string }>(page, `(c) => { const p = c.store.getState().projects.find((p) => p.name === 'bob-api'); return { root: p.root, projectId: p.id }; }`, null);
  writeFileSync(path.join(root, '.env'), 'API_URL=https://api.example.com\n');
  const ws = await daemon<{ id: string; path: string; name: string }>(page, `async (c, projectId) => {
    const id = await c.api.workspaces.newWorktree(projectId, 'env-ask');
    for (let i = 0; i < 100; i++) {
      const ws = c.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id && w.path);
      if (ws) return { id: ws.id, path: ws.path, name: ws.name };
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no worktree');
  }`, projectId);
  writeFileSync(path.join(ws.path, '.env'), 'API_URL=https://staging.example.com\nNEW_FLAG=1\n');
  await daemon(page, `(c, id) => c.api.workspaces.checkEnv(id)`, projectId);

  await sidebar.getByRole('button', { name: 'bob-api', exact: true }).first().click();
  const ask = page.getByRole('status', { name: 'Env changes in this worktree' }).filter({ hasText: ws.name });
  await expect(ask).toBeVisible();
  // NEW_FLAG is new: it went to the main folder by itself. The changed API_URL is asked about.
  await expect(ask.getByText('~API_URL')).toBeVisible();
  await expect(ask.getByText('+NEW_FLAG')).toHaveCount(0);
  expect(readFileSync(path.join(root, '.env'), 'utf8')).toContain('NEW_FLAG=1');
  if (process.env.SHOTS) await page.getByRole('region', { name: 'Environment' }).screenshot({ path: `${process.env.SHOTS}/env-ask-project-page.png` });
  await ask.getByRole('button', { name: 'Save in Beluga' }).click();
  await expect(ask).toHaveCount(0);
  // Now Beluga's: the project's sheet shows it changed over the file, which is left as it was.
  await page.getByRole('button', { name: /^Environment/ }).click();
  const sheet = page.getByRole('dialog', { name: 'bob-api Settings' });
  await expect(sheet.getByLabel('Value of API_URL', { exact: true })).toHaveValue('https://staging.example.com');
  expect(readFileSync(path.join(root, '.env'), 'utf8')).toContain('API_URL=https://api.example.com');
  if (process.env.SHOTS) await sheet.screenshot({ path: `${process.env.SHOTS}/env-sheet-saved-from-worktree.png` });
});
