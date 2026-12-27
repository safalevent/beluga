import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { openGroupChat } from './helpers.js';

/**
 * What the @ and / lists pick shows in the message box as a chip with its kind's icon (a person, an
 * agent, a project, a worktree, a task, a command), the same chip over the room its words take.
 */

const shots = (name: string): string => path.join(import.meta.dirname, '../../../.beluga/scratch/chips', name);

/** A second connection to the demo daemon from the page, for reading its state. */
async function daemon<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(
    async (fn) => {
      const w = window as unknown as { __refs?: Promise<unknown> };
      w.__refs ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
      return new Function('c', `return (${fn})(c)`)(await w.__refs);
    },
    fn,
  ) as Promise<T>;
}

test('picks from the @ and / lists are chips with an icon for their kind', async ({ page }) => {
  await page.goto('/');
  await openGroupChat(page);
  const task = await daemon<string>(page, `(c) => c.store.getState().board.issues.find((i) => !i.archivedAt)?.key ?? ''`);
  const box = page.locator('main textarea').last();
  const words = `/model ask @claude @codex @bob:codex @claude:mia and @mia about @bob-api in @add-auth${task ? ` for @${task}` : ''}`;
  await box.fill(words);
  const layer = page.getByTestId('mention-highlighter');
  for (const [raw, kind] of [
    ['@claude', 'claude'],
    ['@codex', 'claude'],
    ['@bob:codex', 'claude'],
    ['@claude:mia', 'claude'],
    ['@mia', 'friend'],
    ['@bob-api', 'project'],
    ['@add-auth', 'workspace'],
    ...(task ? [[`@${task}`, 'task']] : []),
  ] as const) {
    const chip = layer.locator(`[data-mention-chip="${raw}"]`);
    await expect(chip).toHaveAttribute('data-kind', kind);
    // An icon, and the name without its "@".
    await expect(chip.locator('svg')).toHaveCount(1);
    await expect(chip).toHaveText(raw === '@claude:mia' ? 'mia’s agent' : raw.slice(1));
  }
  await expect(layer.locator('[data-command-chip="/model"] svg')).toHaveCount(1);
  // Each chip stays inside the room its words take.
  const overflow = await layer.locator('[data-mention-chip]').evaluateAll((chips) =>
    chips.filter((c) => c.getBoundingClientRect().right > c.parentElement!.firstElementChild!.getBoundingClientRect().right + 1).map((c) => c.textContent),
  );
  expect(overflow).toEqual([]);
  await box.screenshot({ path: shots('01-box-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await box.screenshot({ path: shots('02-box-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });

  // Backspace right after a chip takes it whole.
  await box.fill('hi @mia');
  await box.press('End');
  await box.press('Backspace');
  await expect(box).toHaveValue('hi ');

  // Sent, the same picks are pills with the same icons.
  await box.fill(`${words.replace('/model ', '')} please`);
  await box.press('Enter');
  const codex = page.getByRole('button', { name: 'Agent codex' }).last();
  await expect(codex).toBeVisible();
  await expect(codex.locator('svg')).toHaveCount(1);
  await codex.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const at = (await codex.boundingBox())!;
  const clip = { x: at.x - 120, y: at.y - 20, width: 760, height: 64 };
  await page.screenshot({ path: shots('03-sent-light.png'), clip });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: shots('04-sent-dark.png'), clip });
});

test('@ offers your factories and computers; one picked with the keyboard is a chip, then a pill', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  // Join the demo's factory, build-box.
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  await page.getByRole('button', { name: 'Add a Computer…' }).click();
  await page.getByRole('button', { name: 'More ways to add a computer' }).click();
  await page.getByRole('menuitem', { name: 'Join a Factory…' }).click();
  await page.getByLabel('The factory’s link or code').fill('BUILDBOX2468');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.keyboard.press('Escape');

  await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  const box = page.locator('main textarea:not(.xterm-helper-textarea)').last();
  const list = page.getByRole('listbox', { name: 'Suggestions' });
  await box.fill('ask @');
  await expect(list.getByText('Places', { exact: true })).toBeVisible();
  await list.getByText('Places', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: shots('04-places-list.png') });
  await box.fill('ask @build');
  const option = list.getByRole('option', { name: /Factory · online/ });
  await expect(option).toBeVisible();
  // The arrows go to it, Return picks it.
  for (let i = 0; i < 12 && (await option.getAttribute('aria-selected')) !== 'true'; i++) await box.press('ArrowDown');
  await box.press('Enter');
  await expect(box).toHaveValue(/^ask @(factory:)?build-box $/);
  const chip = page.getByTestId('mention-highlighter').locator('[data-kind="place"][data-mention-chip]');
  await expect(chip).toHaveText('build-box');
  await box.pressSequentially('to run the tests');
  await page.screenshot({ path: shots('05-place-chip.png') });
  await box.press('Enter');
  await expect(page.getByRole('button', { name: 'Place build-box' })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: shots('06-place-pill.png') });
});

test('a task key that begins another can be typed on to the longer one (BLG-1844)', async ({ page }) => {
  await page.goto('/');
  await openGroupChat(page);
  const keys = await daemon<string[]>(page, `(c) => c.store.getState().board.issues.filter((i) => !i.archivedAt).map((i) => i.key)`);
  const long = keys.find((k) => keys.some((o) => o !== k && k.startsWith(o)))!;
  expect(long, `a key that begins another, in ${keys.join(' ')}`).toBeTruthy();
  const short = keys.find((k) => k !== long && long.startsWith(k))!;
  const box = page.locator('main textarea').last();
  const chip = (key: string) => page.getByTestId('mention-highlighter').locator(`[data-mention-chip="@${key.toLowerCase()}"]`);

  await box.click();
  await box.pressSequentially(`see @${short.toLowerCase()}`);
  await expect(chip(short)).toHaveAttribute('data-kind', 'task');
  await box.pressSequentially(long.slice(short.length));
  await expect(box).toHaveValue(`see @${long.toLowerCase()}`);
  await expect(chip(long)).toHaveAttribute('data-kind', 'task');
  await box.screenshot({ path: shots('04-longer-key.png') });

  // The short one is still a tag of its own.
  await box.fill('');
  await box.pressSequentially(`see @${short.toLowerCase()} now`);
  await expect(box).toHaveValue(`see @${short.toLowerCase()} now`);
  await expect(chip(short)).toHaveCount(1);
});
