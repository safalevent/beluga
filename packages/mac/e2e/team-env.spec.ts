import { expect, test, type Page } from './fixtures.js';

/**
 * A teamed project's env (BLG-1071), against the demo's team scene (BELUGA_DEMO_SCENE=team,
 * core/team/demo.ts): bob's Mac lacks OPENAI_API_KEY and asks for it by name, yours lacks his
 * SENTRY_DSN and offers to ask for it (BLG-1363: Review shows every name ticked, then Ask; he sends
 * it), bob's ask opens the same kind of sheet to tick what goes, and he shares his STRIPE_KEY with the team (Use Them,
 * above a worktree's chat too). The Environment settings show each key with the team: the same,
 * newer at bob, only yours. SHOTS=<folder>: screenshots there.
 */

test.describe.configure({ mode: 'serial' });
test.skip(process.env.BELUGA_DEMO_SCENE !== 'team', 'needs BELUGA_DEMO_SCENE=team');
test.use(process.env.SHOTS ? { deviceScaleFactor: 2 } : {});

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = async (page: Page, name: string, el?: ReturnType<Page['locator']>): Promise<void> => {
  if (!process.env.SHOTS) return;
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await (el ?? page).screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

/** A second connection to the demo daemon from the page, for reading where bob-api lives. */
async function daemon<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(async (fn) => {
    const w = window as unknown as { __teamEnv?: Promise<unknown> };
    w.__teamEnv ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
    return new Function('c', `return (${fn})(c)`)(await w.__teamEnv);
  }, fn) as Promise<T>;
}

test('asked for by name, shared, and in step: the project page, a worktree, the Environment settings', async ({ page }) => {
  test.setTimeout(180_000);
  const { readFileSync, writeFileSync } = await import('node:fs');
  const path = await import('node:path');
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const root = await daemon<string>(page, `(c) => c.store.getState().projects.find((p) => p.name === 'bob-api').root`);
  const dotenv = path.join(root, '.env');
  writeFileSync(dotenv, 'STRIPE_KEY=sk_test_demo_123\nDATABASE_URL=postgres://localhost/api\nOPENAI_API_KEY=sk-demo\n');
  const card = sidebar(page).getByRole('group', { name: 'Talk with friends' });
  if (await card.isVisible()) await card.getByRole('button', { name: 'Turn On' }).click();
  await sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await page.getByRole('button', { name: 'Team Up' }).first().click({ timeout: 60_000 });

  // bob's ask (names only), his share, and yours waiting on him: the project's Environment.
  const ask = page.getByRole('status', { name: /bob asks for 1 key from \.env/ });
  const share = page.getByRole('status', { name: 'bob shared a new value for bob-api' }).first();
  await expect(ask).toBeVisible({ timeout: 40_000 });
  await expect(share).toBeVisible({ timeout: 20_000 });
  const section = page.locator('section').filter({ has: ask }).first();
  await shot(page, '01-project-environment', section);

  // Your Mac lacks bob's DSN: nothing is asked until you Review and Ask.
  const offer = page.getByRole('status', { name: 'bob has 1 key your bob-api env lacks' });
  await expect(offer).toBeVisible({ timeout: 20_000 });
  await offer.getByRole('button', { name: 'Review' }).click();
  const pick = page.getByRole('alertdialog', { name: 'Ask bob for env keys?' });
  await expect(pick.getByRole('checkbox', { name: 'SENTRY_DSN' })).toBeChecked();
  await shot(page, '01b-offer-sheet', pick);
  await pick.getByRole('button', { name: 'Ask for 1 Key' }).click();
  await expect(pick).toBeHidden();

  // bob sends the DSN your Mac asked for.
  await expect.poll(() => readFileSync(dotenv, 'utf8'), { timeout: 20_000 }).toContain('SENTRY_DSN=');
  await expect(page.getByRole('status', { name: 'Asked bob for env keys' })).toBeHidden({ timeout: 20_000 });
  expect(readFileSync(dotenv, 'utf8')).toContain('SENTRY_DSN=');

  // The Environment settings: the team bar, and a mark on each key.
  await section.getByRole('button', { name: 'Open Environment' }).click();
  const sheet = page.getByRole('dialog', { name: 'bob-api Settings' });
  const bar = sheet.getByRole('group', { name: 'Your team’s env' });
  await expect(bar).toContainText('newer at bob', { timeout: 20_000 });
  await expect(sheet.getByRole('button', { name: 'STRIPE_KEY: Newer at a teammate' })).toBeVisible();
  await expect(sheet.getByRole('img', { name: 'DATABASE_URL: In step' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'OPENAI_API_KEY: Only you' })).toBeVisible();
  await shot(page, '02-settings-team-bar', sheet);
  await sheet.getByRole('button', { name: 'STRIPE_KEY: Newer at a teammate' }).click();
  await expect(page.getByRole('menuitem', { name: /Use bob’s/ })).toBeVisible();
  await shot(page, '03-settings-key-menu', sheet);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // Above a worktree's chat: the share, where you work.
  await sidebar(page).getByRole('button', { name: 'webhook-retries' }).first().click();
  const strip = page.getByRole('status', { name: 'bob shared a new value for bob-api' }).first();
  await expect(strip).toBeVisible({ timeout: 20_000 });
  await shot(page, '04-worktree-strip');
  await strip.getByRole('button', { name: 'Use Them' }).click();
  await expect.poll(() => readFileSync(dotenv, 'utf8'), { timeout: 20_000 }).toContain('STRIPE_KEY=sk_test_bob_456');
  await expect(strip).toBeHidden();

  // Send bob the key only you had: everything the same.
  await sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await page.getByRole('status', { name: /bob asks for 1 key/ }).getByRole('button', { name: 'Review' }).click();
  const send = page.getByRole('alertdialog', { name: 'Send env keys to bob?' });
  await expect(send.getByRole('checkbox', { name: 'OPENAI_API_KEY' })).toBeChecked();
  await shot(page, '04b-ask-sheet', send);
  await send.getByRole('button', { name: 'Send 1 Key' }).click();
  await expect(send).toBeHidden();
  await page.getByRole('button', { name: 'Open Environment' }).click();
  await expect(bar).toContainText('In step with bob', { timeout: 30_000 });
  await shot(page, '05-settings-in-step', sheet);
});
