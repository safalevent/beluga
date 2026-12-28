import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from './fixtures.js';

/**
 * An API key pasted into the chat box (BLG-965): a card above the box says what it is and offers to
 * keep it in Beluga; ↩ keeps it, and the message says $NAME instead of the key. A paste with no key
 * (a commit hash, prose) never shows the card. With GIF set to a folder, frames for a GIF too.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const card = (page: Page) => page.locator('[data-key-card]');
const toolbar = (page: Page) => page.locator('main header').first();
const shot = (name: string): string => `../../.beluga/scratch/key-paste/${name}`;

// Fake keys, put together when the test runs: a whole one in the source would stop GitHub's push protection.
const fake = (prefix: string, body: string): string => `${prefix}${body}`;
const OPENAI = fake('sk-proj-', 'Q7vR2mT9kLp4XwZ8nB3cD6fG1hJ5sA0eY4uI7oP2qW9rT6yU3iO8pA1sD5fG7hJ2kL4zX6c');
const STRIPE = fake('sk_live_', '51Hq2Lm7RzX4cV1nB8tY3wK6pJ0dH5sGaPq9Wz2Xc7Vb4Nm1Lk8Jh5Gf3Ds6Aa');

test.use({ deviceScaleFactor: 2 });

async function open(page: Page, name: string, project = 'bob-api'): Promise<void> {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const row = sidebar(page).getByRole('button', { name, exact: true });
  const unfold = sidebar(page).getByRole('button', { name: `Show what's in ${project}` }).first();
  if (!(await row.isVisible()) && (await unfold.isVisible())) await unfold.click();
  await row.click();
  await expect(composer(page)).toBeVisible();
}

/** Paste as you would: the text on the clipboard, then ⌘V into the box. */
async function paste(page: Page, text: string): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
  await composer(page).focus();
  await page.keyboard.press('ControlOrMeta+V');
}

/** The daemon, from the page (as the app talks to it). */
async function daemon<T>(page: Page, fn: string, arg: unknown = null): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const w = window as unknown as { __kp?: Promise<unknown> };
      w.__kp ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
      const c = await w.__kp;
      return new Function('c', 'arg', `return (${fn})(c, arg)`)(c, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

/** The box and the room above it, for pictures of the card. */
async function around(page: Page, room = 230): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = (await page.locator('[data-chat-box]').first().boundingBox())!;
  const top = Math.max(0, box.y - room);
  return { x: Math.max(0, box.x - 16), y: top, width: box.width + 32, height: box.y + box.height + 12 - top };
}

test('a pasted key becomes $NAME: kept for this chat, never in the message', async ({ page }) => {
  mkdirSync(shot(''), { recursive: true });
  await open(page, 'add-auth');
  const wsId = await daemon<string>(page, `(c) => c.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.name === 'add-auth').id`);

  await composer(page).pressSequentially('Can you add AI summaries to the digest email? Here is my key: ');
  await paste(page, OPENAI);
  await expect(card(page)).toHaveAttribute('data-key-card', 'ask');
  await expect(card(page)).toContainText('That looks like an OpenAI API key');
  await expect(card(page)).toContainText('sk-proj-••••zX6c');
  await expect(card(page).getByRole('textbox')).toHaveValue('OPENAI_API_KEY');
  await expect(card(page)).toContainText('for this chat only');
  await page.screenshot({ path: shot('01-card-light.png'), clip: await around(page) });

  // ↩ keeps it (it doesn't send): the message now names the variable, drawn as a key chip.
  await composer(page).press('Enter');
  await expect(card(page)).toHaveAttribute('data-key-card', 'done');
  await expect(composer(page)).toHaveValue('Can you add AI summaries to the digest email? Here is my key: $OPENAI_API_KEY');
  await expect(page.locator('[data-key-chip="OPENAI_API_KEY"]')).toBeVisible();
  await page.waitForTimeout(1_200);
  await page.screenshot({ path: shot('02-kept-light.png'), clip: await around(page) });
  // It stays a while, then folds away.
  await expect(card(page)).toBeHidden({ timeout: 8_000 });

  // The daemon keeps it as this chat's own variable (the screens see only its name).
  const vars = await daemon<Array<{ key: string; value: string }>>(page, `(c, id) => c.api.env.worktree(id).then((w) => w.vars)`, wsId);
  expect(vars).toEqual([{ key: 'OPENAI_API_KEY', value: OPENAI }]);
  await expect.poll(() => daemon<string[]>(page, `(c, id) => c.store.getState().envKeys.worktrees?.[id] ?? []`, wsId)).toEqual(['OPENAI_API_KEY']);

  // The Keys pill lists it: put it in the message again, rename it (the words follow).
  const pill = page.locator('[data-chat-keys]');
  await expect(pill).toHaveText('1 key');
  await pill.click();
  const keysPanel = page.getByRole('dialog', { name: 'Keys for this chat' });
  await expect(keysPanel.locator('[data-chat-key="OPENAI_API_KEY"]')).toContainText('sk-proj-••••zX6c');
  await page.waitForTimeout(300);
  await page.screenshot({ path: shot('07-keys-panel-light.png'), clip: await around(page, 300) });
  await keysPanel.getByRole('button', { name: 'Change OPENAI_API_KEY' }).click();
  await keysPanel.getByLabel('Name').fill('openai key');
  await page.screenshot({ path: shot('08-keys-edit-light.png'), clip: await around(page, 300) });
  await keysPanel.getByRole('button', { name: 'Save' }).click();
  await expect(composer(page)).toHaveValue('Can you add AI summaries to the digest email? Here is my key: $OPENAI_KEY');
  await expect.poll(() => daemon<string[]>(page, `(c, id) => c.store.getState().envKeys.worktrees?.[id] ?? []`, wsId)).toEqual(['OPENAI_KEY']);
  await page.keyboard.press('Escape');

  // "@" offers it first (the pointer out of the way: hovering a row picks it).
  await page.mouse.move(2, 2);
  await composer(page).fill('Also use @');
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option').first()).toContainText('$OPENAI_KEY');
  await page.screenshot({ path: shot('09-at-menu-light.png'), clip: await around(page, 300) });
  await composer(page).press('Enter');
  await expect(composer(page)).toHaveValue('Also use $OPENAI_KEY ');
  await expect(page.locator('[data-key-chip="OPENAI_KEY"]')).toBeVisible();

  // Merging asks whether the project keeps it.
  await toolbar(page).getByRole('button', { name: /^Merge into main/ }).click();
  const panel = page.getByRole('dialog', { name: /^Merge/ });
  await expect(panel.locator('[data-merge-vars]')).toContainText('Keep OPENAI_KEY for bob-api');
  await expect(panel.locator('[data-merge-vars]').getByRole('checkbox')).toBeChecked();
  await panel.screenshot({ path: shot('05-merge-keep.png') });
  await panel.getByRole('button', { name: 'Cancel' }).click();
});

test('↩ straight after the paste never sends the key', async ({ page }) => {
  await open(page, 'add-auth');
  await composer(page).pressSequentially('use ');
  await paste(page, STRIPE);
  // At once: it waits for the look and the card asks, or the card was up already and keeps it.
  await page.keyboard.press('Enter');
  await expect(card(page)).toBeVisible();
  if ((await card(page).getAttribute('data-key-card')) === 'ask') await page.keyboard.press('Enter');
  await expect(composer(page)).toHaveValue('use $STRIPE_SECRET_KEY');
  await expect(page.getByText(STRIPE)).toHaveCount(0);
});
