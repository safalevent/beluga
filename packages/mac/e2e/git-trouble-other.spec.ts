import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * BLG-1222: Create PR stopped by the project's own git hook shows the trouble card, quoting the
 * reason, with Ask Claude to Fix It as the main action. SHOT_DIR=<folder> keeps screenshots of it.
 */

const RAW = [
  'Push blocked: the private-string guard cannot run: its ratel-platform clone is gone (/Users/me/.beluga/workspaces/ratel-7c6b/support-prompts-models-as/ee/src/.git).',
  "error: failed to push some refs to 'github.com:ratel/app.git'",
].join('\n');

const TROUBLE = {
  kind: 'other',
  title: 'GitHub didn’t open the pull request',
  explain: `A check in this project (a git hook) stopped it: “${RAW.split('\n')[0]!.replace(/\.$/, '')}”. Claude can find out what the check needs, fix it and try again.`,
  fixes: [
    { id: 'ask_claude', label: 'Ask Claude to Fix It', detail: 'Claude reads the error in this worktree, fixes what it can and tries again. It asks you before anything it can’t undo.' },
    { id: 'retry', label: 'Try Again', detail: 'Run it again as it is.' },
  ],
  raw: RAW,
};

const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOT_DIR) return;
  // After the sheet's and the menu's opening motion, so the picture is what you see.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
  await page.screenshot({ path: path.join(process.env.SHOT_DIR, name) });
};

const openCard = async (page: Page): Promise<void> => {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  // The same module the app uses (Vite serves one copy), so this is the sheet the daemon's answer opens.
  await page.evaluate(async (trouble) => {
    const sheets = (await import('/src/lib/sheets.ts' as string)) as { openSheet: (s: unknown) => void };
    sheets.openSheet({ kind: 'git_trouble', wsId: 'add-auth', trouble, retry: 'pr' });
  }, TROUBLE);
};

for (const scheme of ['light', 'dark'] as const) {
  test(`a hook that stopped Create PR offers Ask Claude to Fix It (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openCard(page);
    const card = page.getByRole('dialog', { name: 'GitHub didn’t open the pull request' });
    await expect(card).toBeVisible();
    await expect(card).toContainText('A check in this project (a git hook) stopped it');
    await expect(card.getByRole('button', { name: 'Ask Claude to Fix It' })).toBeVisible();
    await shot(page, `${scheme}-1-card.png`);

    await card.getByText('Details', { exact: true }).click();
    await expect(card.getByText(/failed to push some refs/)).toBeVisible();
    await shot(page, `${scheme}-2-details.png`);

    await card.getByRole('button', { name: 'Other ways to fix it' }).click();
    await expect(page.getByRole('menuitem', { name: /Try Again/ })).toBeVisible();
    await shot(page, `${scheme}-3-more.png`);
  });
}
