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
