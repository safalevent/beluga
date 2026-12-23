import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { AccessBook } from '../src/factory/access.js';
import { subscriptionEnv } from '../src/agent/runtime/subscription-home.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { mayActOn } from '../src/factory/owner-rule.js';
import type { ItemPick } from '../src/shared/factory.js';
import type { Live } from '../src/machines/setup.js';

const ADA = 'a'.repeat(32);
const BO = 'b'.repeat(32);
const CHAT = 'chat-1a2b3c4d';
const AT = `ws:${CHAT}`;

const dirs: string[] = [];
const saved = { ...process.env };
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-turns-')));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  process.env.BELUGA_HOME = path.join(tmp(), '.beluga');
  process.env.BELUGA_CLAUDE_HOME = tmp();
});
afterEach(() => {
  process.env = { ...saved };
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function factory(askedBy: object = { kind: 'member', id: ADA, name: 'Ada' }) {
  const store = new Store(initialState('room'));
  let chat: Record<string, unknown> = { id: CHAT, name: 'test chat', path: '/p/c', kind: 'chat', createdAt: 0, model: 'opus', askedBy };
  const put = (next: Record<string, unknown>): void => {
    chat = next;
    store.dispatch({ type: 'projects', projects: [{ id: 'chats', name: 'Chats', root: '', workspaces: [chat] } as never] });
  };
  put(chat);
  const subs = new Subscriptions({ store, setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }), record: () => undefined, setRecord: () => undefined, card: () => undefined, status: async () => ({ state: 'ready', models: [] }), signIn: async () => true, signOut: async () => true, home: { env: subscriptionEnv, remove: () => undefined } as never });
  let next: ((channel: string, member: string | undefined) => string | undefined) | undefined;
  let asker: string | undefined;
  const runs = new FactoryRuns({
    store,
    subscriptions: subs,
    dir: tmp(),
    name: () => 'lucebox',
    command: () => undefined,
    spawn: () => ({}) as Live,
    asker: () => asker,
    host: { attachFactoryQueue: () => undefined, yieldRun: () => false, dropWaiting: () => 0, attachTurns: (n) => void (next = n) },
    workspaces: {
      takeOverWith: () => true,
      setPick: (_channel, pick: ItemPick) => put({ ...Object.fromEntries(Object.entries(chat).filter(([k]) => !['agent', 'model', 'effort'].includes(k))), ...(pick.agent ? { agent: pick.agent } : {}), ...(pick.model ? { model: pick.model } : {}) }),
    },
  }).attach();
  const signIn = async (peer: string): Promise<string> => {
    await runs.signIns.addFor(peer, 'claude', peer.slice(0, 1));
    await subs.check();
    return Object.entries(runs.signIns.book()).find(([, p]) => p === peer)![0].split(':')[1]!;
  };
  return { runs, subs, signIn, model: () => chat.model, turn: (member?: string) => next!(AT, member), as: (peer: string) => (asker = peer) };
}

describe('several members in one chat on a factory (BLG-1766)', () => {
  it('runs each member’s message on their own sign-in and model, and gives the first theirs back', async () => {
    const f = await factory();
    const [ada, bo] = [await f.signIn(ADA), await f.signIn(BO)];
    const account = (): string => f.subs.chosen('claude', { channel: AT });
    expect(account()).toBe(ada);

    // Bo picks a model before writing: Ada's chat stays as it is.
    f.as(BO);
    expect(f.runs.pickFor(AT, { model: 'haiku' })).toBe(true);
    expect([account(), f.model()]).toEqual([ada, 'opus']);

    expect(f.turn(BO)).toBe(BO);
    expect([account(), f.model()]).toEqual([bo, 'haiku']);
    // What no member wrote (a thread reporting back) goes on as whose turn it was.
    expect(f.turn(undefined)).toBe(BO);

    // Ada changes hers while it's Bo's turn, and gets it with her next message.
    f.as(ADA);
    expect(f.runs.pickFor(AT, { model: 'sonnet' })).toBe(true);
    expect(f.model()).toBe('haiku');
    f.turn(ADA);
    expect([account(), f.model()]).toEqual([ada, 'sonnet']);
    expect(f.runs.pickOf(AT, BO)).toMatchObject({ runsWith: { kind: 'mine', agent: 'claude' }, model: 'haiku' });
    // On her own turn her pick is the chat's: the caller changes it there.
    expect(f.runs.pickFor(AT, { model: 'opus' })).toBe(false);
  });

  it('a sentinel’s next step in its chat is never on the account of whoever wrote there since', async () => {
    for (const askedBy of [{ kind: 'member', id: `team:sn_1:${ADA}`, name: 'Ours', sentinel: true }, { kind: 'member', id: ADA, name: 'Ada', sentinel: true }]) {
      const f = await factory(askedBy);
      await f.signIn(ADA);
      const bo = await f.signIn(BO);
      const account = (): string => f.subs.chosen('claude', { channel: AT });
      const before = account();
      // Bo writes in the run's chat: that message is his, on his own.
      f.turn(BO);
      f.runs.setRunsWith(CHAT, { kind: 'mine', agent: 'claude' });
      expect(account()).toBe(bo);
      // The run goes on: no member wrote it.
      f.turn(undefined);
      expect(f.runs.turnOf(AT)).toBe(f.runs.ownerOf(AT));
      expect(account()).toBe(before);
      expect(account()).not.toBe(bo);
    }
  });

  it('a member with no sign-in there runs on the factory’s own, never on the owner’s', async () => {
    const f = await factory();
    const ada = await f.signIn(ADA);
    f.turn(BO);
    expect(f.runs.pickOf(AT, BO).runsWith?.kind).toBe('factory');
    expect(f.subs.chosen('claude', { channel: AT })).not.toBe(ada);
  });

  it('whoever may write in a chat picks for themselves; who may only see it doesn’t', () => {
    const owned = { owner: ADA, letIn: [] };
    expect(mayActOn('workbench.setModel', { ...owned, access: 'open' }, BO, false)).toBe(true);
    expect(mayActOn('workbench.setModel', { ...owned, access: 'claimed' }, BO, false)).toBe(false);
  });
});

describe('what a sentinel’s chat starts', () => {
  it('is as private as that chat, also from everyone else’s and an admin’s view, whoever it says asked for it', () => {
    const book = new AccessBook(path.join(tmp(), 'access.json'), () => 1000);
    let unlocked = false;
    book.sentinelOf = () => ({ id: 'sn_1', owner: ADA });
    book.ownedSentinel = () => ({ id: 'sn_1', owner: ADA, access: unlocked ? 'open' : 'private' });
    const run = { id: 'chat-parent00', createdAt: 500, askedBy: { kind: 'member' as const, id: `team:sn_1:${ADA}`, name: 'Ours', sentinel: true as const } };
    const thread = { id: CHAT, createdAt: 2000, thread: { parent: `ws:${run.id}` } as never };
    book.find = (id) => (id === run.id ? (run as never) : undefined);
    const state = { projects: [{ workspaces: [run, thread] }] } as never;
    expect([...book.hiddenFrom(state, BO)].sort()).toEqual([CHAT, run.id]);
    expect([...book.hiddenFromAdmin(state, BO)].sort()).toEqual([CHAT, run.id]);
    expect(book.hiddenFrom(state, ADA).size).toBe(0);
    unlocked = true;
    expect(book.hiddenFrom(state, BO).size).toBe(0);
  });
});

describe('what new work on a factory starts as (BLG-1767)', () => {
  const by = (id: string) => ({ kind: 'member' as const, id, name: id });
  it('is Private for a member’s, and what was there before keeps what it had', () => {
    const book = new AccessBook(path.join(tmp(), 'access.json'), () => 1000);
    const chat = { id: CHAT, askedBy: by(ADA), createdAt: 2000 };
    const parent = { ...chat, id: 'chat-parent00' };
    book.find = (id) => (id === parent.id ? (parent as never) : undefined);
    expect(book.owned(chat)).toEqual({ owner: ADA, access: 'private', letIn: [] });
    expect(book.owned({ ...chat, createdAt: 500 }).access).toBe('open');
    // Nobody would see the factory's own work; a Slack thread's people answer in it.
    expect(book.owned({ id: CHAT, createdAt: 2000 }).access).toBe('open');
    expect(book.owned({ ...chat, fromSlack: { where: '#dev' } }).access).toBe('open');
    // A thread has what its chat has.
    const thread = { ...chat, thread: { parent: `ws:${parent.id}` } as never };
    expect(book.owned(thread).access).toBe('private');
    book.set({ projects: [{ workspaces: [parent] }] } as never, ADA, false, { kind: 'chat', id: parent.id }, 'open');
    expect(book.owned(thread).access).toBe('open');
  });
});
