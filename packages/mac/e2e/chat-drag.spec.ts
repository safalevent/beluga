import { expect, test, type Locator, type Page } from './fixtures.js';

/**
 * Dragging a chat's row onto a chat (layout/chat-drag.tsx): a chip goes in the target's draft and
 * nothing is sent. What's carried is the row itself; the chat that would take it lights up. Esc
 * cancels; the same chat and the room do nothing.
 */

// A slower hand and a video for the proof (CHAT_DRAG_VIDEO=1).
const filming = Boolean(process.env.CHAT_DRAG_VIDEO);
test.use({ video: filming ? { mode: 'on', size: { width: 1440, height: 900 } } : 'off' });
const STEPS = filming ? 30 : 8;
const pause = async (page: Page): Promise<void> => {
  if (filming) await page.waitForTimeout(700);
};

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const ghost = (page: Page) => page.locator('[data-chat-ghost]');

/** A second connection to the demo daemon from the page (the app's own boot code), for driving it. */
async function daemon<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(
    async (fn) => {
      const w = window as unknown as { __drag?: Promise<unknown> };
      w.__drag ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
      return new Function('c', `return (${fn})(c)`)(await w.__drag);
    },
    fn,
  ) as Promise<T>;
}

/** The sidebar's own rows for two worktrees (a plan's stay off it). */
async function setUp(page: Page): Promise<{ self: string; a: Worktree; b: Worktree }> {
  await page.goto('/');
  // The projects drawn first: a fold button read before then is never found.
  await expect(sidebar(page).getByRole('button', { name: /^(Show what's in|Fold) bob-api$/ }).first()).toBeVisible();
  for (const project of ['bob-api', 'landing']) {
    const unfold = sidebar(page).getByRole('button', { name: `Show what's in ${project}` }).first();
    if (await unfold.isVisible()) await unfold.click();
  }
  const { self, all } = await daemon<{ self: string; all: Worktree[] }>(page, `(c) => { const s = c.store.getState(); return { self: s.selfId, all: s.projects.flatMap((p) => p.workspaces).filter((w) => w.kind === 'worktree' && !w.archived).map((w) => ({ id: w.id, name: w.name })) }; }`);
  const rows: Worktree[] = [];
  for (const w of all) if (await rowOf(page, w).count()) rows.push(w);
  if (rows.length < 2) throw new Error(`Two worktrees with rows are needed, among: ${all.map((w) => w.name).join(', ')}`);
  return { self, a: rows[0]!, b: rows[1]! };
}

interface Worktree {
  readonly id: string;
  readonly name: string;
}

const rowOf = (page: Page, w: Worktree) => sidebar(page).locator(`[data-chat-row="ws:${w.id}"]`).first();
const boxIn = (page: Page, w: Worktree) => page.getByRole('textbox', { name: `Tell Claude what to do in ${w.name}` });
const chip = (self: string, w: Worktree): string => `@${w.name} (chat: ${self}/ws:${w.id})`;
/** The chat that would take a drop: its conversation veiled, its box glowing. */
const glow = (page: Page) => page.locator('[data-chat-drop="box"]');
const veil = (page: Page) => page.locator('[data-chat-drop="pane"]');

/**
 * What a box would send: the box shows a chat as a short mention, a chip with its title
 * (chat/chat-box.ts), never its ref; out it goes whole, ref and all.
 */
async function sentFrom(page: Page, box: Locator): Promise<string> {
  const value = await box.inputValue();
  if (value.includes('(chat: ')) return `still whole in the box: ${value}`;
  return daemon<string>(page, `(c) => import('/src/chat/chat-box.ts').then((m) => m.plainWords(${JSON.stringify(value)}, c.store.getState()))`);
}
/**
 * What you sent from these chats: your words and your agent asks in their channels only. The demo's
 * friends say things in the room on timers, and those must not count.
 */
const sent = (page: Page, ...chats: Worktree[]): Promise<number> => {
  const channels = JSON.stringify(chats.map((w) => `ws:${w.id}`));
  return daemon<number>(page, `(c) => { const s = c.store.getState(); const here = ${channels}; return s.log.filter((l) => here.includes(l.channel) && ((l.type === 'chat' && l.from === s.selfId && !l.byAgent) || (l.type === 'agent' && l.requester === s.selfId))).length; }`);
};

/** Pick a row up and hold it over `to`, as a hand would. */
async function lift(page: Page, row: Locator, to: Locator): Promise<void> {
  const from = (await row.boundingBox())!;
  const over = (await to.boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 64, from.y + from.height / 2 + 6, { steps: 3 });
  await page.mouse.move(over.x + over.width / 2, over.y + over.height / 2, { steps: STEPS });
  await pause(page);
}

test('a row dropped on the open composer: a chip at the cursor, nothing sent', async ({ page }) => {
  const { self, a, b } = await setUp(page);
  await rowOf(page, a).click();
  const box = boxIn(page, a);
  await box.fill('compare this with');
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(12, 12));
  const before = await sent(page, a, b);
  await pause(page);
  await lift(page, rowOf(page, b), box);
  // The row itself is carried, as wide as it is in the sidebar less its nesting, swinging as it goes.
  await expect(ghost(page)).toContainText(b.name);
  const nesting = await rowOf(page, b).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft) - 8);
  const [carried, row] = await Promise.all([ghost(page).boundingBox(), rowOf(page, b).boundingBox()]);
  expect(Math.abs(carried!.width - (row!.width - nesting))).toBeLessThan(row!.width * 0.06);
  await expect(glow(page)).toBeVisible();
  await expect(veil(page)).toBeVisible();
  await page.mouse.up();
  await expect(glow(page)).toHaveCount(0);
  await expect.poll(() => sentFrom(page, box)).toBe(`compare this ${chip(self, b)} with`);
  await expect(page.getByLabel('Chat mentioned')).toContainText(b.name);
  await expect(ghost(page)).toHaveCount(0);
  await pause(page);
  expect(await sent(page, a, b)).toBe(before);
  // Still where it was: the drop opens nothing.
  await expect(box).toBeVisible();
  await box.fill('');
});
