import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeSubscriptionHome, subscriptionEnv, subscriptionHomeDir } from '../src/agent/runtime/subscription-home.js';
import { runAsAsker } from '../src/core/client-context.js';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { attachFactoryExtension, attachFactoryHost, factoriesOf, factoryCall } from '../src/factory/host.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { type OwnSignInPort, maskEmail, readAccountEmail } from '../src/factory/own-sign-ins.js';
import { codexDeviceCode } from '../src/factory/sign-in-flow.js';
import { MEMBER, memberMay } from '../src/factory/member-coverage.js';
import { shownAs } from '../src/factory/sign-ins.js';
import type { Live } from '../src/machines/setup.js';
import type { FactoryView } from '../src/shared/factory.js';
import type { Project } from '../src/workspaces/types.js';

const A = 'Ada_peer_id_0000000000';
const B = 'Bo_peer_id_00000000000';
const FID = 'f'.repeat(64);
const saved = { ...process.env };
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-signin-')));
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

/** The provider's sign-in, pretended: prints its link, takes a code, ends. */
function provider() {
  const started: Array<{ file: string; args: readonly string[]; env: Readonly<Record<string, string>>; typed: string[] }> = [];
  let signedIn = new Set<string>();
  const spawn = (file: string, args: readonly string[], env: Readonly<Record<string, string>>): Live => {
    const outs: Array<(t: string) => void> = [];
    const exits: Array<(c: number | null) => void> = [];
    const me = { file, args, env, typed: [] as string[] };
    started.push(me);
    const dir = env.CLAUDE_CONFIG_DIR ?? env.CODEX_HOME ?? '';
    setTimeout(() => {
      for (const o of outs) o(args.includes('--device-auth') ? 'Open https://auth.openai.com/codex/device\nEnter this one-time code: ABCD-12345\n' : 'visit: https://claude.ai/oauth/authorize?code=true&x=1\nPaste code here if prompted > ');
      if (args.includes('--device-auth'))
        setTimeout(() => {
          signedIn = new Set([...signedIn, dir]);
          for (const e of exits) e(0);
        }, 5);
    }, 5);
    return {
      onOut: (l) => void outs.push(l),
      onExit: (l) => void exits.push(l),
      write: (text) => {
        me.typed.push(text);
        signedIn = new Set([...signedIn, dir]);
        setTimeout(() => exits.forEach((e) => e(0)), 5);
      },
      kill: () => exits.forEach((e) => e(null)),
    };
  };
  return { spawn, started, signedIn: (dir: string) => signedIn.has(dir) };
}

/** A factory daemon's own store and Subscriptions (the real folders), with two members' chats, a factory host and Runs With. */
function factoryDaemon(ownSignIn?: OwnSignInPort, main: { in: boolean } = { in: false }, now?: () => number, answers?: (endpoint: string) => Promise<boolean>) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
  const ws = (id: string, by?: string) => ({ id, name: id, path: `/p/${id}`, kind: 'worktree', createdAt: 0, ...(by ? { askedBy: { kind: 'member', id: by, name: by.slice(0, 3) } } : {}) });
  store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws('wt-a', A), ws('wt-b', B), ws('wt-l', A), ws('wt-own')] } as unknown as Project] });
  const p = provider();
  const subs = new Subscriptions({
    store,
    setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }),
    record: (id) => ({ projectId: 'p', ...(id ? {} : {}) }),
    setRecord: () => undefined,
    card: () => undefined,
    // The factory's main sign-in is its Linux user's own login (no env): `main.in` says whether it's signed in.
    status: async (_runtime, env) => ({ state: (env ? p.signedIn(Object.values(env())[0] ?? '') : main.in) ? 'ready' : 'signed_out', models: [] }),
    signIn: async () => {
      throw new Error('a factory never opens a terminal to sign in');
    },
    signOut: async () => true,
    home: { env: subscriptionEnv, remove: removeSubscriptionHome },
  });
  const session = {};
  const view: FactoryView = { id: FID, name: 'build-box', kind: 'Ubuntu', icon: 'server', online: true, version: '1', you: { role: 'member', signIns: [] }, members: [], items: [], requests: [], knocks: [], runners: [], queue: [], limits: { running: 4, perMember: 2 }, load: 0, slack: { connected: false } };
  attachFactoryHost(session, { list: () => [view], call: () => 'the host' });
  const dropped: string[] = [];
  const host = { attachFactoryQueue: () => undefined, yieldRun: () => false, dropWaiting: (c: string) => (dropped.push(c), 1) };
  const runs = new FactoryRuns({ store, subscriptions: subs, host, isAdmin: (peer) => peer === B, dir: path.join(root, '.beluga', 'factory'), name: () => 'build-box', command: (runtime, env) => [runtime, ...(runtime === 'codex' ? ['login'] : ['auth', 'login']), `#${Object.keys(env)[0]}`], spawn: p.spawn, ...(ownSignIn ? { ownSignIn } : {}), ...(now ? { now } : {}), ...(answers ? { answers } : {}) }).attach();
  attachFactoryExtension(session, runs);
  const as = <T>(peer: string, fn: () => T): T => runAsAsker({ kind: 'member', id: peer, name: peer.slice(0, 3) }, fn);
  /** The environment a chat's run starts with, as subscribedRuntime sets it. */
  const runEnv = (channel: string): Readonly<Record<string, string>> => {
    const id = subs.chosen('claude', { channel });
    return id === 'main' ? {} : subs.env('claude', id);
  };
  return { store, subs, runs, session, p, as, runEnv, dropped };
}

describe('signing in on a factory from a member’s app', () => {
  it('start gives a link, paste finishes it in that member’s own folder, remove signs it out', async () => {
    const f = factoryDaemon();
    const link = (await f.as(A, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude']))) as { url: string; paste?: boolean };
    expect(link).toMatchObject({ url: 'https://claude.ai/oauth/authorize?code=true&x=1', paste: true, agent: 'claude' });
    const [run] = f.p.started;
    const [id] = Object.keys(f.runs.signIns.book()).map((k) => k.split(':')[1]!);
    expect(run!.env.CLAUDE_CONFIG_DIR).toBe(subscriptionHomeDir('claude', id!));
    // No browser on the factory (Windows has no `true` command: cmd's no-op there).
    expect(run!.env.BROWSER).toBe(process.platform === 'win32' ? 'cmd /c rem' : 'true');
    await f.as(A, () => factoryCall(f.session, 'factory.signIn.paste', [FID, 'claude', ' CODE-123 ']));
    expect(run!.typed).toEqual(['CODE-123\n']);
    expect(f.store.getState().subscriptionState[`claude:${id}`]?.signedIn).toBe(true);
    // Not a member: the factory's own terminal signs in its own way.
    await expect(Promise.resolve().then(() => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude']))).rejects.toThrow(/from your app/);

    // Codex's device sign-in ends by itself.
    const codex = (await f.as(A, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'codex']))) as { url: string; code?: string };
    expect(codex).toMatchObject({ url: 'https://auth.openai.com/codex/device', code: 'ABCD-12345' });
    expect(f.p.started[1]!.args).toContain('--device-auth');

    await f.as(A, () => factoryCall(f.session, 'factory.signIn.remove', [FID, 'claude']));
    expect(Object.keys(f.runs.signIns.book()).filter((k) => k.startsWith('claude:'))).toEqual([]);
    expect(f.store.getState().prefs.subscriptions.claude?.extra ?? []).toEqual([]);
  });

  it('each member’s run starts with their own CLAUDE_CONFIG_DIR, a local model with none, the factory’s own work on its own', async () => {
    // The factory's own login is signed in (signed out, its work would wait).
    const f = factoryDaemon(undefined, { in: true });
    for (const peer of [A, B]) {
      await f.as(peer, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude']));
      await f.as(peer, () => factoryCall(f.session, 'factory.signIn.paste', [FID, 'claude', 'x']));
    }
    const [a, b] = [A, B].map((peer) => Object.entries(f.runs.signIns.book()).find(([, p]) => p === peer)![0].split(':')[1]!);
    expect(f.runEnv('ws:wt-a').CLAUDE_CONFIG_DIR).toBe(subscriptionHomeDir('claude', a!));
    expect(f.runEnv('ws:wt-b').CLAUDE_CONFIG_DIR).toBe(subscriptionHomeDir('claude', b!));
    f.runs.setRunsWith('wt-l', { kind: 'local', endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen3' });
    expect(f.runEnv('ws:wt-l')).toEqual({});
    // Work the factory started itself: its own sign-in.
    expect(f.runEnv('ws:wt-own')).toEqual({});
    // Not a factory item (the room): as Subscriptions always chose.
    expect(f.subs.chosen('claude', { channel: 'room' })).toBe('main');
  });

  it('the view says your own sign-ins and the factory’s runners; other members see only whose agent it is', async () => {
    const f = factoryDaemon();
    await f.as(A, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude']));
    await f.as(A, () => factoryCall(f.session, 'factory.signIn.paste', [FID, 'claude', 'x']));
    expect(f.as(A, () => factoriesOf(f.session))[0]!.you.signIns).toEqual(['claude']);
    const forB = f.as(B, () => factoriesOf(f.session))[0]!;
    expect(forB.you.signIns).toEqual([]);
    expect(forB.runners).toEqual([{ id: 'claude:main', kind: 'subscription', agent: 'claude', label: 'The factory’s Claude', signedIn: false }, { id: 'codex:main', kind: 'subscription', agent: 'codex', label: 'The factory’s Codex' }]);
    // A member's sign-in names never reach another's view.
    expect(JSON.stringify(forB)).not.toMatch(/Claude Ada|sub-/);
    expect(shownAs('Ada', 'claude')).toBe('Ada’s Claude');
    // An admin adds a local model as a runner; other methods still go to the factory's host.
    const local = (await f.as(B, () => factoryCall(f.session, 'factory.runners.add', [FID, { kind: 'local', endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen3' }]))) as { id: string };
    expect(f.runs.runnerList().map((r) => r.id)).toContain(local.id);
    expect(factoryCall(f.session, 'factory.invite', [FID])).toBe('the host');
  });

  it('reads Codex’s device link and code', () => {
    expect(codexDeviceCode('Follow these steps\n1. Open https://auth.openai.com/codex/device\n2. Enter this one-time code ABCD-12345')).toEqual({ url: 'https://auth.openai.com/codex/device', code: 'ABCD-12345' });
    expect(codexDeviceCode('starting…')).toBeUndefined();
  });

  it('the factory’s queue in its view, and its owner or an admin moves, cancels and sets its limits', async () => {
    const f = factoryDaemon();
    const q = f.runs.queue!;
    f.runs.setPrivate((id) => id === 'wt-l');
    q.setLimits({ pinned: 1 });
    const endA = q.start('ws:wt-a');
    q.admit('ws:wt-l');
    q.admit('ws:wt-b');
    const forB = f.as(B, () => factoriesOf(f.session))[0]!;
    expect(forB.queue.map((i) => [i.id, i.state, i.position, i.owner, i.what])).toEqual([
      ['ws:wt-a', 'running', 0, A, 'wt-a'],
      // B runs nothing: B goes first, though A waited longer.
      ['ws:wt-b', 'queued', 1, B, 'wt-b'],
      ['ws:wt-l', 'queued', 2, A, 'wt-l'],
    ]);
    expect(forB.queue[0]!.runsWith).toEqual({ kind: 'factory', id: 'claude:main' });
    expect(forB.limits).toEqual({ running: 1, perMember: 64, mode: 'pinned' });
    // Each member's row counts their work that runs and waits.
    const rows = f.runs.view({ ...forB, members: [A, B].map((peerId) => ({ peerId, name: peerId.slice(0, 3), role: 'member' as const, online: true, running: 0, queued: 0 })) }).members;
    expect(rows.map((m) => [m.peerId, m.running, m.queued])).toEqual([[A, 1, 1], [B, 0, 1]]);
    // A's private item: an admin sees it; another member sees Private work, with its owner.
    const forOther = await runAsAsker({ kind: 'member', id: 'Cy_peer_id_00000000000', name: 'Cy' }, () => factoryCall(f.session, 'factory.queue.list', [FID])) as Array<{ what: string; owner: string }>;
    expect(forOther[2]).toMatchObject({ what: 'Private work', owner: A });
    // An admin moves A's first, past the fair order; A may not take B's out; B may.
    expect((await f.as(B, () => factoryCall(f.session, 'factory.queue.move', [FID, 'ws:wt-l', 1])) as Array<{ id: string }>).filter((i) => i.id !== 'ws:wt-a').map((i) => i.id)).toEqual(['ws:wt-l', 'ws:wt-b']);
    await expect(Promise.resolve().then(() => f.as(A, () => factoryCall(f.session, 'factory.queue.cancel', [FID, 'ws:wt-b'])))).rejects.toThrow(/another member’s/);
    await f.as(B, () => factoryCall(f.session, 'factory.queue.cancel', [FID, 'ws:wt-b']));
    expect(f.dropped).toEqual(['ws:wt-b']);
    expect(q.line().map((w) => w.key)).toEqual(['ws:wt-l']);
    // Auto again (from where it is now), with a ceiling for each member.
    q.setLimits({ pinned: 4 });
    await f.as(B, () => factoryCall(f.session, 'factory.queue.limits', [FID, { running: 8, perMember: 1, mode: 'auto' }]));
    expect(q.limits()).toEqual({ running: 4, perMember: 1 });
    expect(q.admit('ws:wt-l')).toMatchObject({ go: false, why: 'Waiting: each member runs 1 at once here' });
    endA();
    expect(q.admit('ws:wt-l').go).toBe(true);
    // What finished in the last day stays listed.
    expect(f.runs.queueItems(B).find((i) => i.id === 'ws:wt-a')?.state).toBe('done');
  });

  it('the factory’s own sign-in says whose account it is (admins only), and Sign Out runs its logout there', async () => {
    const outs: Array<[string, Readonly<Record<string, string>>]> = [];
    let out = false;
    const f = factoryDaemon({ account: async (agent) => (agent === 'claude' && !out ? 'kayra@example.com' : undefined), signOut: async (agent, env) => (outs.push([agent, env]), (out = true)) });
    f.runs.runnerList(); // asks the CLI, in the background
    await new Promise((r) => setTimeout(r, 0));
    const forAdmin = f.as(B, () => factoriesOf(f.session))[0]!;
    expect(forAdmin.runners.find((r) => r.id === 'claude:main')).toMatchObject({ account: 'k•••@example.com' });
    expect(f.as(A, () => factoriesOf(f.session))[0]!.runners.find((r) => r.id === 'claude:main')).not.toHaveProperty('account');
    // An admin signs it out: its own logout, in its own folder, and it stays listed.
    await f.as(B, () => factoryCall(f.session, 'factory.runners.remove', [FID, 'claude:main']));
    // In its Linux user's own login (no folder of Beluga's), never in an empty one of Beluga's.
    expect(outs).toEqual([['claude', {}]]);
    expect(f.runs.runnerList().map((r) => r.id)).toContain('claude:main');
  });

  it('Sign Out of the factory’s own really signs it out: an error when it didn’t, and the next run waits (live bug)', async () => {
    const main = { in: true };
    const envs: Array<Readonly<Record<string, string>>> = [];
    let logoutWorks = false;
    const port: OwnSignInPort = {
      account: async (_agent, env) => (envs.push(env), main.in ? 'kayra@example.com' : undefined),
      signOut: async (_agent, env) => (envs.push(env), logoutWorks && (main.in = false), true),
    };
    const f = factoryDaemon(port, main);
    await f.subs.check();
    f.runs.setRunsWith('wt-a', { kind: 'factory', id: 'claude:main' });
    expect(f.subs.chosen('claude', { channel: 'ws:wt-a' })).toBe('main');
    // The admin sees whose account it is.
    f.as(B, () => factoriesOf(f.session));
    await new Promise((r) => setTimeout(r, 0));
    const shown = f.as(B, () => factoriesOf(f.session))[0]!;
    expect(shown.runners.find((r) => r.id === 'claude:main')).toMatchObject({ account: 'k•••@example.com' });
    expect(shown.you.accounts?.[0]?.factory).toMatchObject({ account: 'k•••@example.com' });

    // A logout that leaves it signed in: an error, never OK; still signed in, still named.
    await expect(f.as(B, () => factoryCall(f.session, 'factory.signIn.remove', [FID, 'claude', 'factory']))).rejects.toThrow(/still signed in/);
    expect(f.subs.chosen('claude', { channel: 'ws:wt-a' })).toBe('main');

    // One that works: signed out at once, and the next run on it waits, not signed in.
    logoutWorks = true;
    await f.as(B, () => factoryCall(f.session, 'factory.runners.remove', [FID, 'claude:main']));
    expect(() => f.subs.chosen('claude', { channel: 'ws:wt-a' })).toThrow(/not signed in/);
    expect(f.as(B, () => factoriesOf(f.session))[0]!.you.accounts?.[0]?.factory).toEqual({ label: 'The factory’s Claude', signedIn: false });
    // Every logout and account check ran in its Linux user's own login: no folder of Beluga's.
    expect(envs.every((e) => Object.keys(e).length === 0)).toBe(true);

    // An admin signs it in again: known at once, and work runs on it again.
    const ask = (await f.as(B, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude', 'factory']))) as { confirm: string };
    await f.as(B, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude', 'factory', ask.confirm]));
    expect(f.p.started.at(-1)!.env).toEqual({ BROWSER: process.platform === 'win32' ? 'cmd /c rem' : 'true' });
    main.in = true;
    await f.as(B, () => factoryCall(f.session, 'factory.signIn.paste', [FID, 'claude', 'x', 'factory']));
    expect(f.subs.chosen('claude', { channel: 'ws:wt-a' })).toBe('main');
  });

  it('a failed logout of the factory’s own is an error on both ways in, and it stays signed in (BLG-1681)', async () => {
    for (const fail of [async () => false, async () => Promise.reject(new Error('claude crashed'))]) {
      const main = { in: true };
      const f = factoryDaemon({ account: async () => (main.in ? 'kayra@example.com' : undefined), signOut: fail }, main);
      await f.subs.check();
      f.runs.setRunsWith('wt-a', { kind: 'factory', id: 'claude:main' });
      await expect(f.as(B, () => factoryCall(f.session, 'factory.signIn.remove', [FID, 'claude', 'factory']))).rejects.toThrow();
      await expect(f.as(B, () => factoryCall(f.session, 'factory.runners.remove', [FID, 'claude:main']))).rejects.toThrow();
      // Nothing claims it signed out: work still runs on it.
      expect(f.subs.chosen('claude', { channel: 'ws:wt-a' })).toBe('main');
    }
  });

  it('reads the account from claude auth status, and masks it', () => {
    expect(readAccountEmail('{"loggedIn":true,"email":"kayra@example.com"}')).toBe('kayra@example.com');
    expect(readAccountEmail('{"loggedIn":false,"email":"kayra@example.com"}')).toBeUndefined();
    expect(readAccountEmail('nope')).toBeUndefined();
    expect(maskEmail('kayra@example.com')).toBe('k•••@example.com');
  });
});

describe('two kinds of account on a factory, kept apart (BLG-1646)', () => {
  /** Every method a member's app may call that signs an account in or out there, and what it signs. */
  const SIGN_IN_METHODS = /sign[A-Z]?[a-z]*In\b|signIn|signOut|login|logout|^factory\.runners\./i;
  // Exercised below as a member; the rest that match are refused through a factory, or aren't an agent's account.
  const EXERCISED = ['factory.signIn.start', 'factory.signIn.paste', 'factory.signIn.remove', 'factory.runners.add', 'factory.runners.remove'];
  // A member's own GitHub, kept under their peer id (git-owner.ts); the factory's own is FACTORY_GIT, which no member is (runs-here member()).
  const OWN_GITHUB = ['factory.github.signIn', 'factory.github.signOut'];
  // An MCP server's own sign-in (admins only), not Claude's or Codex's account.
  const NOT_AN_AGENT_ACCOUNT = ['claudeCode.mcpSignIn', 'claudeCode.mcpSignedIn'];

  it('every sign-in entry point called by a member never writes the factory’s own store', async () => {
    const outs: string[] = [];
    const f = factoryDaemon({ account: async () => 'kayra@example.com', signOut: async (agent) => (outs.push(agent), true) });
    const open = Object.keys(MEMBER).filter((m) => SIGN_IN_METHODS.test(m) && memberMay(m) !== 'refuse');
    expect(open.filter((m) => ![...EXERCISED, ...OWN_GITHUB, ...NOT_AN_AGENT_ACCOUNT].includes(m))).toEqual([]);
    // The ones that sign Claude in where the run is: refused through a factory (they'd write its own).
    expect(['workbench.signInClaude', 'workbench.agentSignIn', 'subscriptions.signIn', 'subscriptions.add', 'account.signIn'].map(memberMay)).toEqual(Array(5).fill('refuse'));

    const settingsBut = () => JSON.stringify(Object.entries(f.store.getState().prefs.subscriptions).map(([k, v]) => [k, (({ extra: _x, ...rest }) => rest)(v ?? { extra: [] })]).filter(([, rest]) => Object.keys(rest as object).length));
    const before = settingsBut();
    const tryAs = (peer: string, method: Parameters<typeof factoryCall>[1], args: unknown[]) => Promise.resolve().then(() => f.as(peer, () => factoryCall(f.session, method, [FID, ...args])));
    // A's own: works, in A's own folder.
    await tryAs(A, 'factory.signIn.start', ['claude']);
    await tryAs(A, 'factory.signIn.start', ['claude', 'mine']);
    await tryAs(A, 'factory.signIn.paste', ['claude', 'x', 'mine']);
    await tryAs(A, 'factory.signIn.start', ['codex']);
    // The factory's own: refused for a member, with or without a confirm.
    for (const [method, args] of [
      ['factory.signIn.start', ['claude', 'factory']],
      ['factory.signIn.start', ['claude', 'factory', '0'.repeat(32)]],
      ['factory.signIn.start', ['codex', 'factory']],
      ['factory.signIn.paste', ['claude', 'x', 'factory']],
      ['factory.signIn.remove', ['claude', 'factory']],
      ['factory.runners.add', [{ kind: 'github' }]],
      ['factory.runners.add', [{ kind: 'subscription', agent: 'claude' }]],
      ['factory.runners.remove', ['claude:main']],
      ['factory.runners.remove', ['github']],
    ] as const)
      await expect(tryAs(A, method, [...args]), method).rejects.toThrow(/admin/);
    // A peer id the book couldn't keep (it would read back as the factory's own): never a member's sign-in.
    await expect(tryAs('factory', 'factory.signIn.start', ['claude'])).rejects.toThrow(/from your app/);
    await tryAs(A, 'factory.signIn.remove', ['claude']);

    // Nothing ran in the factory's own folder, nothing signed it out, and its main one is as it was.
    const mainDir = undefined;
    expect(f.p.started.length).toBe(3);
    for (const run of f.p.started) {
      const dir = run.env.CLAUDE_CONFIG_DIR ?? run.env.CODEX_HOME;
      expect(dir).toMatch(/sub-[0-9a-f]{8}/);
      expect(dir).not.toBe(mainDir);
    }
    expect(outs).toEqual([]);
    expect(Object.values(f.runs.signIns.book()).every((peer) => peer === A)).toBe(true);
    // The factory's own settings (its main ones, its default) unchanged: only A's own were added.
    expect(settingsBut()).toBe(before);
    // A member's sign-in never becomes the factory's own, even by an admin.
    const [aKey] = Object.keys(f.runs.signIns.book());
    const [runtime, id] = aKey!.split(':') as ['codex', string];
    expect(() => f.runs.signIns.setOwner(runtime, id, { kind: 'factory' })).toThrow(/never becomes the factory’s/);
  });

  it('an admin signs the factory’s own in only with a fresh confirm from their app', async () => {
    const f = factoryDaemon();
    const ask = (peer: string, confirm?: string) => f.as(peer, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude', 'factory', ...(confirm ? [confirm] : [])])) as Promise<{ confirm?: string; words?: string; url?: string }>;
    const first = await ask(B);
    expect(first).toMatchObject({ target: 'factory', confirm: expect.stringMatching(/^[0-9a-f]{32}$/), words: expect.stringContaining('factory’s own Claude') });
    expect(f.p.started).toEqual([]);
    // Another's confirm, or a made-up one: asked again, nothing started.
    expect((await ask(B, '1'.repeat(32))).confirm).toBeDefined();
    await expect(Promise.resolve().then(() => ask(A, first.confirm))).rejects.toThrow(/admin/);
    const second = await ask(B);
    const started = await ask(B, second.confirm);
    expect(started.url).toMatch(/^https:\/\/claude\.ai/);
    expect(f.p.started).toHaveLength(1);
    // In its Linux user's own login: no config folder of Beluga's set.
    expect(f.p.started[0]!.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    // Used once.
    expect((await ask(B, second.confirm)).confirm).toBeDefined();
    expect(f.p.started).toHaveLength(1);
    await f.as(B, () => factoryCall(f.session, 'factory.signIn.paste', [FID, 'claude', 'x', 'factory']));
    expect(f.p.started[0]!.typed).toEqual(['x\n']);
  });

  it('the view has both accounts for each agent, with their names and no token', async () => {
    const f = factoryDaemon({ account: async (_agent, env) => (Object.keys(env).length && env.CLAUDE_CONFIG_DIR?.includes('sub-') ? 'ada@example.com' : 'kayra@example.com'), signOut: async () => true });
    await f.as(A, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude']));
    await f.as(A, () => factoryCall(f.session, 'factory.signIn.paste', [FID, 'claude', 'x']));
    // The factory's own Claude is signed in (its Linux user's login).
    f.store.dispatch({ type: 'subscription_state', states: { ...f.store.getState().subscriptionState, 'claude:main': { signedIn: true } } } as never);
    f.as(A, () => factoriesOf(f.session));
    await new Promise((r) => setTimeout(r, 0));
    const forA = f.as(A, () => factoriesOf(f.session))[0]!;
    expect(forA.you.accounts).toEqual([
      // A member: the factory's own account (an admin's email) isn't named, only whose it is.
      { agent: 'claude', mine: { label: 'Your Claude', signedIn: true, account: 'a•••@example.com' }, factory: { label: 'The factory’s Claude', signedIn: true } },
      // Codex isn't signed in on the factory: no account to name.
      { agent: 'codex', factory: { label: 'The factory’s Codex', signedIn: false } },
    ]);
    // An admin (B) sees the factory's own account by name, and none of A's.
    f.as(B, () => factoriesOf(f.session));
    await new Promise((r) => setTimeout(r, 0));
    const forB = f.as(B, () => factoriesOf(f.session))[0]!;
    expect(forB.you.accounts?.every((a) => a.mine === undefined)).toBe(true);
    expect(forB.you.accounts?.[0]?.factory).toEqual({ label: 'The factory’s Claude', signedIn: true, account: 'k•••@example.com' });
    // A member's view has no email of the factory's anywhere (accounts, runners): only their own.
    expect(JSON.stringify(forA)).not.toMatch(/k•••/);
    const text = JSON.stringify([forA, forB]);
    expect(text).not.toMatch(/ada@|kayra@|CLAUDE_CONFIG_DIR|CODEX_HOME|sub-[0-9a-f]|token/i);
  });
});

describe('the model of a member’s sentinel (docs/factory.md, Sentinels)', () => {
  it('is theirs, the factory’s or a local one that answers now; never another member’s, and never one switched to by itself', async () => {
    const up = new Set(['http://127.0.0.1:1111/v1']);
    const f = factoryDaemon(undefined, { in: false }, undefined, async (e) => up.has(e));
    for (const [endpoint, model] of [['http://127.0.0.1:1111/v1', 'qwen'], ['http://127.0.0.1:2222/v1', 'gemma']] as const) await f.as(B, () => factoryCall(f.session, 'factory.runners.add', [FID, { kind: 'local', endpoint, model }]));
    // Bo signs in there; Ada doesn't.
    await f.as(B, () => factoryCall(f.session, 'factory.signIn.start', [FID, 'claude']));
    await f.as(B, () => factoryCall(f.session, 'factory.signIn.paste', [FID, 'claude', 'CODE']));
    const look = (owner: string, choice: object) => f.runs.sentinelModel(owner, 'sn_1', choice);

    expect(await look(A, { runtime: 'local', model: 'qwen' })).toMatchObject({ label: 'qwen on build-box' });
    expect((await look(A, { runtime: 'local', model: 'qwen' })).why).toBeUndefined();
    expect((await look(A, { runtime: 'local', model: 'gemma' })).why).toMatch(/doesn’t answer/);
    expect((await look(A, { runtime: 'local', model: 'llama' })).why).toMatch(/no local model called llama/);
    // Ada's own Claude isn't there: she hears so. Bo's is never offered to her, nor used.
    expect((await look(A, { runsWith: { kind: 'mine', agent: 'claude' } })).why).toMatch(/no Claude sign-in/);
    const bo = await look(B, { runtime: 'claude', model: 'opus' });
    expect(bo).toMatchObject({ label: 'Your Claude · opus', agent: { runtime: 'claude', model: 'opus' } });
    expect(bo.why).toBeUndefined();
    // Used, the run's chat goes on Bo's own sign-in.
    bo.use!('wt-b');
    expect(f.runEnv('ws:wt-b').CLAUDE_CONFIG_DIR).toContain('sub-');
    // Unlocked, it is nobody's: "Your Claude" is the factory's own, never the one Bo signed in.
    const ours = await look('', { runsWith: { kind: 'mine', agent: 'claude' } });
    expect(ours.label).toBe('The factory’s Claude');
    expect(ours.why).toMatch(/factory’s Claude is not signed in/);
    expect((await look('', { runtime: 'local', model: 'qwen' })).why).toBeUndefined();
  });
});
