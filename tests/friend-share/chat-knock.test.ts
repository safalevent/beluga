import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ChatKnockDeps, ChatKnocks } from '../../src/core/friend-share/chat-knock.js';
import type { ChatKnock, MyChatKnock } from '../../src/core/friend-share-store.js';
import type { WsRole } from '../../src/protocol.js';
import { createDemoWorkspaces } from '../../src/demo.js';
import { SLOW, befriend, crowd, settle } from '../mesh/helpers.js';
import { mac } from './helpers.js';

/** Knocking on a friend's chat from its link: only a person's yes shares it, and a no says nothing about it. */

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-knock-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function door(over: Partial<ChatKnockDeps> = {}) {
  const sent: unknown[] = [];
  const letIn: string[] = [];
  const passed: unknown[] = [];
  let at: { knocks: readonly ChatKnock[]; mine: readonly MyChatKnock[] } = { knocks: [], mine: [] };
  let now = 1_000_000;
  const knocks = new ChatKnocks({
    dir,
    isFriend: (p) => p !== 'stranger',
    nameFor: (p) => p,
    blocked: (p) => p === 'blocked',
    cannot: () => undefined,
    send: (to, m) => void sent.push([to, m]),
    pass: (m) => (passed.push(m), 0),
    chat: (id) => (id.startsWith('c') ? { title: `Secret ${id}`, kind: 'chat' } : undefined),
    roles: () => ({}),
    letIn: (p, ws, role) => void letIn.push(`${p} ${ws} ${role}`),
    arrived: () => false,
    dispatch: (a) => void (a.type === 'fshare_knocks' && (at = a)),
    notify: () => undefined,
    intend: () => undefined,
    now: () => now,
    ...over,
  });
  return { knocks, sent, letIn, passed, waiting: () => at.knocks, mine: () => at.mine, later: (ms: number) => void (now += ms) };
}
const knock = (id: string, ws: string) => ({ k: 'chat_knock' as const, id, ws });
const no = (id: string) => ({ k: 'chat_knock_answer', id, answer: 'no' });

describe('at your door', () => {
  it('a knock shares nothing until you answer, and tells nothing of the chat', () => {
    const d = door();
    d.knocks.receive('mia', knock('k1', 'c1'));
    expect([d.sent, d.letIn]).toEqual([[], []]);
    d.knocks.answer(d.waiting()[0]!.id, 'decline');
    expect(d.sent).toEqual([['mia', no('k1')]]);
    // One that isn't there says so to nobody: it looks like a knock you haven't answered.
    d.knocks.receive('mia', knock('k2', 'gone'));
    expect(d.sent).toHaveLength(1);
    // Asked again at once: a no by itself, with no new card.
    d.knocks.receive('mia', knock('k3', 'c1'));
    expect(d.waiting()).toEqual([]);
    d.later(2 * 3_600_000);
    d.knocks.receive('mia', knock('k4', 'c1'));
    d.knocks.answer(d.waiting()[0]!.id, 'view');
    expect(d.letIn).toEqual(['mia c1 view']);
    expect(d.sent.at(-1)).toEqual(['mia', { k: 'chat_knock_answer', id: 'k4', answer: 'view' }]);
  });

  it('strangers, people you blocked and a knock from days ago get no card and no answer', () => {
    const d = door();
    d.knocks.receive('stranger', knock('k1', 'c1'));
    d.knocks.receive('blocked', knock('k2', 'c1'));
    d.knocks.receive('mia', { ...knock('k4', 'c1'), at: 1_000_000 - 25 * 3_600_000 });
    d.knocks.receivePassed({ f: 'stranger', m: knock('k3', 'c1') });
    expect([d.waiting(), d.sent, d.passed]).toEqual([[], [], []]);
  });

  it('two friends who send the same id stay apart, and one can’t flood you', () => {
    const d = door();
    d.knocks.receive('mia', knock('same', 'c1'));
    d.knocks.receive('bob', knock('same', 'c1'));
    d.knocks.answer(d.waiting().find((k) => k.peerId === 'bob')!.id, 'view');
    expect(d.letIn).toEqual(['bob c1 view']);
    d.knocks.receive('bob', { k: 'chat_knock_cancel', id: 'same' });
    expect(d.waiting().map((k) => k.peerId)).toEqual(['mia']);
    let cards = 1;
    for (let i = 2; i < 12; i++) {
      d.knocks.receive('mia', knock(`k${i}`, `c${i}`));
      if (d.waiting().some((k) => k.workspaceId === `c${i}`)) cards++;
      d.knocks.receive('mia', { k: 'chat_knock_cancel', id: `k${i}` });
    }
    expect(cards).toBe(5);
  });

  it('never raises the role someone has in the project, as it is when you answer', () => {
    let project: WsRole | undefined;
    const d = door({ roles: () => (project ? { project } : {}) });
    d.knocks.receive('mia', knock('k1', 'c1'));
    project = 'view';
    // Shared with them since the card was drawn: it says so first.
    expect(() => d.knocks.answer(d.waiting()[0]!.id, 'contribute')).toThrow(/changed/);
    expect(d.letIn).toEqual([]);
    d.knocks.answer(d.waiting()[0]!.id, 'contribute');
    expect(d.letIn).toEqual(['mia c1 view']);
  });

  it('a knock older than a day lets nobody in', () => {
    const d = door();
    d.knocks.receive('mia', knock('k1', 'c1'));
    d.later(25 * 3_600_000);
    expect(() => d.knocks.answer(d.waiting()[0]!.id, 'view')).toThrow();
    expect(d.letIn).toEqual([]);
  });
});

it('only the friend you knocked on can answer it', () => {
  const opened: unknown[] = [];
  const d = door({ arrived: () => true, intend: (i) => void opened.push(i) });
  const { id } = d.knocks.knock('mia', 'c1');
  d.knocks.receive('bob', { k: 'chat_knock_answer', id, answer: 'contribute' });
  expect([opened.length, d.mine().length]).toEqual([0, 1]);
  d.knocks.receive('mia', { k: 'chat_knock_answer', id, answer: 'view' });
  expect(opened).toEqual([{ type: 'navigate', view: { kind: 'shared', owner: 'mia', id: 'c1', tab: 'chat' } }]);
  expect(() => d.knocks.knock('stranger', 'c1')).toThrow(/friends/);
});

it('over the network: a friend knocks, is let in as a viewer, and has that one chat', async () => {
  const net = await crowd();
  const workspaces = await createDemoWorkspaces();
  const chat = await workspaces.createStandaloneChat('trip plans', dir);
  const other = await workspaces.createStandaloneChat('private plans', dir);
  const ata = await mac(net, 'ata', { workspaces });
  const kay = await mac(net, 'kay');
  try {
    await befriend(ata.person, kay.person);
    kay.shares.knocks.knock(ata.id, chat.id);
    await settle(() => ata.store.getState().chatKnocks.length === 1);
    expect(kay.store.getState().shared).toEqual([]);
    ata.shares.knocks.answer(ata.store.getState().chatKnocks[0]!.id, 'view');
    await settle(() => kay.store.getState().shared.some((w) => w.id === chat.id) && kay.store.getState().myChatKnocks.length === 0);
    expect(kay.store.getState().shared.map((w) => [w.id, w.role])).toEqual([[chat.id, 'view']]);
    expect(kay.store.getState().shared.some((w) => w.id === other.id)).toBe(false);
  } finally {
    await ata.close();
    await kay.close();
    await net.close();
  }
}, 60_000 * SLOW);
