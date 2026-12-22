import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeSubscriptionHome, subscriptionEnv, subscriptionHomeDir } from '../src/agent/runtime/subscription-home.js';
import { runAsAsker } from '../src/core/client-context.js';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { attachFactoryExtension, attachFactoryHost, factoriesOf, factoryCall } from '../src/factory/host.js';
import { mailOverLink } from '../src/factory/mailbox.js';
import { FactoryQueue } from '../src/factory/queue.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { RunsWithRefused, resolveRunsWith } from '../src/factory/runs-with.js';
import { SpendBook } from '../src/factory/spend.js';
import type { Live } from '../src/machines/setup.js';
import type { Identity } from '../src/net/crypto.js';
import { MAIL_LABEL, sha256Hex } from '../src/net/mailbox/handler.js';
import { signText } from '../src/net/mesh/keys.js';
import type { FactoryView } from '../src/shared/factory.js';
import type { Project } from '../src/workspaces/types.js';
import { useFactoryNet } from './factory-net.js';

/**
 * Shared resources with three members on one factory (BLG-1671): each member's runs use their own
 * sign-in folder and account, a member at their plan limit makes only their own work wait, the queue
 * takes turns fairly, spend counts per person, and the mailbox delivers between members.
 */

const A = 'Ada_peer_id_0000000000';
const B = 'Bo_peer_id_00000000000';
const C = 'Cy_peer_id_00000000000';
const MEMBERS = [A, B, C] as const;
const FID = 'f'.repeat(64);
const saved = { ...process.env };
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-share-')));
  process.env.BELUGA_HOME = path.join(root, '.beluga');
  process.env.BELUGA_CLAUDE_HOME = path.join(root, '.claude');
  process.env.BELUGA_CODEX_HOME = path.join(root, '.codex');
  mkdirSync(path.join(root, '.claude'), { recursive: true });
  mkdirSync(path.join(root, '.codex'), { recursive: true });
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

/** The provider's sign-in, pretended: a code pasted signs that folder in, as the member who pasted it. */
function provider() {
  const accounts = new Map<string, string>();
  const started: Array<{ env: Readonly<Record<string, string>> }> = [];
  let pasting = '';
  const spawn = (_file: string, _args: readonly string[], env: Readonly<Record<string, string>>): Live => {
    const outs: Array<(t: string) => void> = [];
    const exits: Array<(c: number | null) => void> = [];
    started.push({ env });
    const dir = env.CLAUDE_CONFIG_DIR ?? env.CODEX_HOME ?? '';
    setTimeout(() => outs.forEach((o) => o('visit: https://claude.ai/oauth/authorize?code=true&x=1\nPaste code here if prompted > ')), 5);
    return {
      onOut: (l) => void outs.push(l),
      onExit: (l) => void exits.push(l),
      write: () => {
        accounts.set(dir, pasting);
        setTimeout(() => exits.forEach((e) => e(0)), 5);
      },
      kill: () => exits.forEach((e) => e(null)),
    };
  };
  return { spawn, started, accounts, as: (email: string) => void (pasting = email) };
}

/** A factory daemon with three members' worktrees (B is its admin), their sign-ins and its queue. */
function factoryDaemon() {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
  const ws = (id: string, by?: string) => ({ id, name: id, path: `/p/${id}`, kind: 'worktree', createdAt: 0, ...(by ? { askedBy: { kind: 'member', id: by, name: by.slice(0, 3) } } : {}) });
  store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws('wt-a', A), ws('wt-b', B), ws('wt-c', C), ws('wt-own')] } as unknown as Project] });
  const p = provider();
  const main = { in: true };
  const subs = new Subscriptions({
    store,
    setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }),
    record: () => ({ projectId: 'p' }),
    setRecord: () => undefined,
    card: () => undefined,
    status: async (_runtime, env) => ({ state: (env ? p.accounts.has(Object.values(env())[0] ?? '') : main.in) ? 'ready' : 'signed_out', models: [] }),
    signIn: async () => {
      throw new Error('a factory never opens a terminal to sign in');
    },
    signOut: async () => true,
    home: { env: subscriptionEnv, remove: removeSubscriptionHome },
  });
  const session = {};
  const view: FactoryView = { id: FID, name: 'build-box', kind: 'Ubuntu', icon: 'server', online: true, version: '1', you: { role: 'member', signIns: [] }, members: [], items: [], requests: [], knocks: [], runners: [], queue: [], limits: { running: 4, perMember: 2 }, load: 0, slack: { connected: false } };
  attachFactoryHost(session, { list: () => [view], call: () => 'the host' });
  const yielded: string[] = [];
  const host = { attachFactoryQueue: () => undefined, yieldRun: (c: string) => (yielded.push(c), true), dropWaiting: () => 1 };
  const ownSignIn = { account: async (_agent: string, env: Readonly<Record<string, string>>) => (Object.keys(env).length ? p.accounts.get(env.CLAUDE_CONFIG_DIR ?? '') : 'factory@example.com'), signOut: async () => true };
  const runs = new FactoryRuns({ store, subscriptions: subs, host, ownSignIn, isAdmin: (peer) => peer === B, dir: path.join(root, '.beluga', 'factory'), name: () => 'build-box', command: (runtime) => [runtime, 'auth', 'login'], spawn: p.spawn }).attach();
  attachFactoryExtension(session, runs);
  const as = <T>(peer: string, fn: () => T): T => runAsAsker({ kind: 'member', id: peer, name: peer.slice(0, 3) }, fn);
  const call = (peer: string, method: Parameters<typeof factoryCall>[1], ...args: unknown[]) => Promise.resolve().then(() => as(peer, () => factoryCall(session, method, [FID, ...args])));
  /** The folder a chat's run starts in (no folder: the factory's own login). */
  const runDir = (channel: string): string | undefined => {
    const id = subs.chosen('claude', { channel });
    return id === 'main' ? undefined : subs.env('claude', id).CLAUDE_CONFIG_DIR;
  };
  const keyOf = (peer: string): string => Object.entries(runs.signIns.book()).find(([, p2]) => p2 === peer)![0];
  const dirOf = (peer: string): string => subscriptionHomeDir('claude', keyOf(peer).split(':')[1]!);
  return { store, subs, runs, session, p, as, call, runDir, keyOf, dirOf, yielded, main };
}

/** Each member signs in to their own Claude account on the factory, from their app. */
async function signInAll(f: ReturnType<typeof factoryDaemon>, who: readonly string[] = MEMBERS): Promise<void> {
  for (const peer of who) {
    await f.call(peer, 'factory.signIn.start', 'claude');
    f.p.as(`${peer.slice(0, 3).toLowerCase()}@example.com`);
    await f.call(peer, 'factory.signIn.paste', 'claude', 'code');
  }
}

describe('each member’s own sign-in, with three members', () => {
  it('runs each member’s work at once in their own folder and account; another’s sign-in or the factory’s own only when chosen', async () => {
    const f = factoryDaemon();
    await signInAll(f);
    const q = f.runs.queue!;
    // All three start at once (limit 4): each run in its own folder, signed in to its own account.
    const ends = MEMBERS.map((_, i) => {
      const ch = `ws:${['wt-a', 'wt-b', 'wt-c'][i]}`;
      expect(q.admit(ch).go).toBe(true);
      return q.start(ch);
    });
    expect(q.runs().running.map((r) => r.owner).sort()).toEqual([...MEMBERS].sort());
    const dirs = ['wt-a', 'wt-b', 'wt-c'].map((w) => f.runDir(`ws:${w}`)!);
    expect(new Set(dirs).size).toBe(3);
    for (const [i, peer] of MEMBERS.entries()) {
      expect(dirs[i]).toBe(f.dirOf(peer));
      expect(f.p.accounts.get(dirs[i]!)).toBe(`${peer.slice(0, 3).toLowerCase()}@example.com`);
    }
    ends.forEach((end) => end());

    // Never on another member's sign-in, asked or not.
    const ctx = (f.runs as unknown as { context(): Parameters<typeof resolveRunsWith>[1] }).context();
    expect(() => resolveRunsWith({ owner: A, runsWith: { kind: 'mine', agent: 'claude' }, picked: f.keyOf(B) }, ctx)).toThrow(RunsWithRefused);
    // C signs out: C's work waits for C's own sign-in; it never falls to A's, B's or the factory's own.
    await f.call(C, 'factory.signIn.remove', 'claude');
    expect(() => f.runDir('ws:wt-c')).toThrow(/You have no Claude sign-in/);
    // Only when C chooses the factory's own does it run there.
    f.runs.setRunsWith('wt-c', { kind: 'factory', id: 'claude:main' });
    expect(f.runDir('ws:wt-c')).toBeUndefined();
    expect(f.subs.chosen('claude', { channel: 'ws:wt-c' })).toBe('main');
    // The others' are as they were.
    expect(f.runDir('ws:wt-a')).toBe(f.dirOf(A));
    expect(f.runDir('ws:wt-b')).toBe(f.dirOf(B));
  });

  it('a member at their plan limit makes only their own work wait', async () => {
    const f = factoryDaemon();
    await signInAll(f);
    const q = f.runs.queue!;
    const aKey = f.keyOf(A);
    const until = Date.now() + 3_600_000;
    f.store.dispatch({ type: 'subscription_state', states: { ...f.store.getState().subscriptionState, [aKey]: { signedIn: true, limitedUntil: until } } } as never);
    // The run itself: A's waits with why, B's and C's go on.
    expect(() => f.runDir('ws:wt-a')).toThrow(/at its limit/);
    expect(f.runDir('ws:wt-b')).toBe(f.dirOf(B));
    expect(f.runDir('ws:wt-c')).toBe(f.dirOf(C));
    // The queue (health holds A's sign-in): A's waits, the others start; A's place isn't lost.
    const reading = f.runs.signInReadings().find((r) => r.key === aKey)!;
    expect(reading).toMatchObject({ owner: A, limitedUntil: until });
    q.hold({ kind: 'signIn', key: aKey }, 'Waiting: Claude (A’s) is at its limit');
    expect(q.admit('ws:wt-a')).toMatchObject({ go: false, why: expect.stringMatching(/at its limit/) });
    expect(q.admit('ws:wt-b').go).toBe(true);
    q.start('ws:wt-b');
    expect(q.admit('ws:wt-c').go).toBe(true);
    q.start('ws:wt-c');
    q.hold({ kind: 'signIn', key: aKey }, undefined);
    expect(q.admit('ws:wt-a').go).toBe(true);
  });

  it('sign-out and leaving remove only that member’s folder; the factory’s own is never set from a member’s flow', async () => {
    const f = factoryDaemon();
    await signInAll(f);
    const [da, db, dc] = MEMBERS.map((p) => f.dirOf(p));
    for (const d of [da, db, dc]) expect(existsSync(d!)).toBe(true);
    // C signs out: C's folder only.
    await f.call(C, 'factory.signIn.remove', 'claude');
    expect([existsSync(da!), existsSync(db!), existsSync(dc!)]).toEqual([true, true, false]);
    // A leaves (or is removed): A's folder only.
    await f.runs.memberRemoved(A);
    expect([existsSync(da!), existsSync(db!)]).toEqual([false, true]);
    expect(Object.values(f.runs.signIns.book())).toEqual([B]);

    // Nobody's flow touched the factory's own: no run in its login, its account still the factory's.
    expect(f.p.started.every((s) => /sub-[0-9a-f]{8}/.test(s.env.CLAUDE_CONFIG_DIR ?? ''))).toBe(true);
    await expect(f.call(A, 'factory.signIn.start', 'claude', 'factory')).rejects.toThrow(/admin/);
    await expect(f.call(C, 'factory.signIn.paste', 'claude', 'x', 'factory')).rejects.toThrow(/admin/);
    // Admins see the factory's own account by name; members see only whose it is.
    f.as(B, () => factoriesOf(f.session));
    await new Promise((r) => setTimeout(r, 0));
    expect(f.as(B, () => factoriesOf(f.session))[0]!.you.accounts?.[0]?.factory).toMatchObject({ account: 'f•••@example.com' });
    expect(f.as(C, () => factoriesOf(f.session))[0]!.you.accounts?.[0]?.factory).not.toHaveProperty('account');
  });

  it('counts each member’s spend on the factory’s key apart: one past the limit waits, the others don’t', async () => {
    const f = factoryDaemon();
    await f.call(B, 'factory.upkeep.set', { ...f.runs.upkeep(), spendPerDay: 5 });
    for (const w of ['wt-a', 'wt-b', 'wt-c']) f.runs.setRunsWith(w, { kind: 'factory', id: 'key-0123abcd' });
    f.runs.usage('ws:wt-a', 3);
    f.runs.usage('ws:wt-b', 1);
    f.runs.usage('ws:wt-a', 2.5);
    expect(MEMBERS.map((p) => f.runs.spend.spent(p))).toEqual([5.5, 1, 0]);
    expect(f.runs.spendWhy('ws:wt-a')).toMatch(/Waiting/);
    expect(f.runs.spendWhy('ws:wt-b')).toBeUndefined();
    expect(f.runs.spendWhy('ws:wt-c')).toBeUndefined();
    expect(f.yielded).toEqual(['ws:wt-a']);
    // A new day: everyone starts again.
    let now = Date.parse('2026-12-21T12:00:00');
    const book = new SpendBook(undefined, () => now);
    book.add(A, 4);
    book.add(C, 1);
    now += 86_400_000;
    expect(MEMBERS.map((p) => book.spent(p))).toEqual([0, 0, 0]);
  });
});

describe('the queue with three members', () => {
  /** Every start with equal load (each with `per` waiting) under `limit`: no member gets two turns ahead of another. */
  function fairRun(limit: number, per: number, order: 'by-member' | 'mixed') {
    let t = 1_000;
    const q = new FactoryQueue({ name: 'build-box', now: () => t });
    q.setLimits({ pinned: limit });
    const keys = order === 'by-member' ? MEMBERS.flatMap((m) => Array.from({ length: per }, (_, i) => [m, `${m}-${i}`] as const)) : Array.from({ length: per }, (_, i) => MEMBERS.map((m) => [m, `${m}-${i}`] as const)).flat();
    for (const [m, k] of keys) {
      t++;
      q.wait(k, m);
    }
    const turns: Record<string, number> = { [A]: 0, [B]: 0, [C]: 0 };
    const left = new Map(keys.map(([m, k]) => [k, m]));
    const running: Array<() => void> = [];
    let worst = 0;
    while (left.size) {
      t++;
      for (const [k, m] of [...left]) {
        if (!q.admit(k, m).go) continue;
        running.push(q.start(k));
        left.delete(k);
        turns[m]!++;
        // While everyone still has work waiting, nobody is more than one turn ahead.
        if (MEMBERS.every((x) => [...left.values()].includes(x) || turns[x] === per)) worst = Math.max(worst, Math.max(...Object.values(turns)) - Math.min(...Object.values(turns)));
      }
      running.shift()?.();
    }
    return { turns, worst };
  }

  it('gives no member more than one turn behind another under equal load', () => {
    for (const limit of [1, 2, 3, 4]) {
      for (const order of ['by-member', 'mixed'] as const) {
        const { turns, worst } = fairRun(limit, 5, order);
        expect(turns, `${limit} ${order}`).toEqual({ [A]: 5, [B]: 5, [C]: 5 });
        expect(worst, `${limit} ${order}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('the mailbox with three members, over their own links', () => {
  const net = useFactoryNet();

  const put = async (from: Identity, to: string, id: string) => {
    const sealed = `{"sealed":"${id}"}`;
    return { id, from: from.peerId, key: from.publicKey, sealed, sig: signText(from, MAIL_LABEL, `put:${to}:${id}:${await sha256Hex(sealed)}`) };
  };
  const take = (who: Identity) => {
    const at = Date.now();
    return { key: who.publicKey, at, sig: signText(who, MAIL_LABEL, `take:${who.peerId}:${at}`) };
  };

  it('delivers between members and to the admin, each taking only their own', async () => {
    const { box, alice, bob } = await net.factoryWithTwo();
    const carol = await net.install('Carol');
    await carol.machines.joinFactory((await box.factory!.invite()).link);
    const apps = [alice, bob, carol];
    expect(box.factory!.members.isAdmin(alice.identity.peerId)).toBe(true);
    const send = async (from: (typeof apps)[number], action: '' | 'take', boxOf: string, body: Record<string, unknown>) => mailOverLink(await from.machines.openLink(from.machines.factories()[0]!), action, boxOf, body, 20_000);

    // Each sends one to each other: the two members to the admin (Alice) too.
    for (const from of apps)
      for (const to of apps) {
        if (from === to) continue;
        const answer = await send(from, '', to.identity.peerId, await put(from.identity, to.identity.peerId, `m-${from.name}-${to.name}`));
        expect(answer, `${from.name} → ${to.name}`).not.toHaveProperty('refused');
      }
    expect(box.factory!.mail.total().items).toBe(6);

    // Each takes their own, and only theirs.
    for (const me of apps) {
      const got = (await send(me, 'take', me.identity.peerId, take(me.identity))) as { mail?: Array<{ id: string }> };
      expect((got.mail ?? []).map((m) => m.id).sort(), me.name).toEqual(apps.filter((a) => a !== me).map((a) => `m-${a.name}-${me.name}`).sort());
    }
    // Bob can't take Carol's.
    const theirs = await send(bob, 'take', carol.identity.peerId, take(bob.identity));
    expect(theirs).toHaveProperty('refused', 403);
  }, 120_000);
});
