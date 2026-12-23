import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type EndingDeps, SlackEndings } from '../src/core/slack/endings.js';
import { slackEndsOf } from '../src/core/slack/offers.js';
import type { Workspace } from '../src/workspaces/types.js';

/** The summary a Slack thread gets before its chat is merged, archived or deleted: asked once, posted once, and nothing lost. */

const CHAT = 'ws:c1';
let home: string;
beforeEach(() => void (home = mkdtempSync(path.join(tmpdir(), 'beluga-endings-'))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

function setup(over: Partial<EndingDeps> = {}) {
  const ends = new Map<string, 'send' | 'done'>();
  const said: string[] = [];
  const thread: string[] = [];
  const deps: EndingDeps = {
    file: path.join(home, 'endings.json'),
    offered: (c) => !ends.has(c),
    agreed: (c) => ends.get(c) === 'send',
    settle: (c, a) => void (a ? ends.set(c, a) : ends.delete(c)),
    threadOf: () => ({ channel: 'C1', thread: '1.0' }),
    read: () => 'the work',
    write: async (job) => `sum of ${job.content}`,
    post: async (job) => void thread.push(job.id),
    inThread: async (job) => thread.includes(job.id),
    ask: async (_c, _w, channel) => (said.push(`ask ${channel}`), true),
    failed: (_j, why) => void said.push(`failed ${why}`),
    retryMs: [0],
    ...over,
  };
  return { ends, said, thread, deps, make: () => new SlackEndings(deps) };
}
const DELETE = { id: 'c1', how: 'delete' as const, told: ['t1'] };

describe('a summary before a Slack chat goes', () => {
  it('asks once, in the chat that ordered it, and posts once for a merge and the delete after it', async () => {
    const t = setup();
    const e = t.make();
    await Promise.all([e.ask([CHAT], 'merge', 'ws:boss'), e.ask([CHAT], 'delete', 'ws:other')]);
    expect(e.ask([CHAT], 'delete', 'ws:boss')).toBeUndefined();
    e.merged(CHAT, 'Merged.');
    expect(await e.beforeLeaving([CHAT], DELETE)).toBe(true);
    e.left([CHAT], true);
    expect(t.said).toEqual(['ask ws:boss']);
    expect(t.thread).toHaveLength(1);
    expect(e.beforeLeaving([CHAT], DELETE)).toBeUndefined();
  });

  it('a dialog’s answer closes a card that waits, and a no holds nothing up', async () => {
    const t = setup({ ask: (_c, _w, _ch, signal) => new Promise((r) => signal.addEventListener('abort', () => r(false))) });
    const e = t.make();
    const waits = e.ask([CHAT], 'delete', 'ws:boss');
    e.answer([CHAT], true);
    await waits;
    expect(t.ends.get(CHAT)).toBe('send');
    const no = setup();
    const f = no.make();
    f.answer([CHAT], false);
    expect(f.beforeLeaving([CHAT], DELETE)).toBeUndefined();
  });

  it('after a restart it finishes the delete, and never posts what the thread has already', async () => {
    // Slack took the message, and Beluga stopped before it heard so.
    const t = setup();
    const stopped = setup({ ...t.deps, post: async (job) => (t.thread.push(job.id), new Promise<void>(() => undefined)) });
    const first = stopped.make();
    first.answer([CHAT], true);
    void first.beforeLeaving([CHAT], DELETE);
    await expect.poll(() => t.thread.length).toBe(1);

    const second = t.make();
    const left: unknown[] = [];
    let gone: Promise<unknown> | undefined;
    second.resume((leaving) => (left.push(leaving), (gone = second.beforeLeaving([CHAT], leaving))));
    expect(await gone).toBe(true);
    second.left([CHAT], true);
    expect(left).toEqual([DELETE]);
    expect(t.thread).toHaveLength(1);
    const third: unknown[] = [];
    t.make().resume((l) => void third.push(l));
    expect(third).toEqual([]);
  });

  it('an answer for an action that didn’t happen is asked for again, one already used is not', async () => {
    const t = setup();
    const e = t.make();
    e.answer([CHAT], false);
    e.notDone([CHAT]);
    expect(t.deps.offered(CHAT)).toBe(true);
    e.answer([CHAT], false);
    e.merged(CHAT, 'Merged.');
    e.left([CHAT], false);
    expect(t.deps.offered(CHAT)).toBe(false);
  });

  it('a delete refused after a restart is not tried again at the next one', async () => {
    const t = setup();
    const stopped = setup({ ...t.deps, write: () => new Promise(() => undefined) }).make();
    stopped.answer([CHAT], true);
    void stopped.beforeLeaving([CHAT], DELETE);
    const second = t.make();
    second.resume(() => Promise.resolve(second.left([CHAT], false)));
    const again: unknown[] = [];
    t.make().resume((l) => void again.push(l));
    expect(again).toEqual([]);
    expect(t.thread).toEqual([]);
    expect(t.deps.offered(CHAT)).toBe(true);
  });

  it('a try after a lost answer finds the message that did arrive', async () => {
    let online = false;
    const t = setup({
      post: async (job) => (t.thread.push(job.id), Promise.reject(new Error('no answer'))),
      inThread: async (job) => (online ? t.thread.includes(job.id) : Promise.reject(new Error('offline'))),
    });
    const e = t.make();
    e.answer([CHAT], true);
    expect(await e.beforeLeaving([CHAT], DELETE)).toBe(false);
    online = true;
    e.answer([CHAT], true);
    expect(await e.beforeLeaving([CHAT], DELETE)).toBe(true);
    expect(t.thread).toHaveLength(1);
  });

  it('a post that fails keeps the chat, says why, and may be offered again', async () => {
    const t = setup({ post: async () => Promise.reject(new Error('Slack can’t be reached')) });
    const e = t.make();
    e.answer([CHAT], true);
    expect(await e.beforeLeaving([CHAT], DELETE)).toBe(false);
    expect(t.said).toEqual(['failed Slack can’t be reached']);
    expect(t.deps.offered(CHAT)).toBe(true);
  });
});

it('an archive ends the Slack chats that go, a merge the one above it', () => {
  const ws = (id: string, extra: object = {}): Workspace => ({ id, external: false, ...extra }) as unknown as Workspace;
  const all = [ws('c1'), ws('wt', { chat: 'c1' })];
  const has = (c: string): boolean => c === CHAT;
  expect(slackEndsOf(all, ['c1', 'wt'], 'archive', has)).toEqual([CHAT]);
  expect(slackEndsOf(all, ['wt'], 'archive', has)).toEqual([]);
  expect(slackEndsOf(all, ['wt'], 'merge', has)).toEqual([CHAT]);
});
