import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { HeldAsks } from '../src/core/held-asks.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';

/**
 * Writing in a worktree while it's still being made (Open in Worktree on a pull request, a new
 * worktree): the page and its message box show at once, what you write is in its conversation at
 * once, and its agent gets it once git has made the folder. If it can't be made, you're told.
 */

const keys = deriveKeys(generateSecret());
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];
const home = process.env.BELUGA_HOME;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-held-')));
  process.env.BELUGA_HOME = path.join(base, 'beluga-home');
  terminals = new TerminalManager();
  hub = await startHub({ keys });
});

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  process.env.BELUGA_HOME = home;
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

/** A project whose origin has a teammate's branch, fix/email, for a pull request to be on. */
function repo(): string {
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(base, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), '# app\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  git(dir, 'push', '-q', 'origin', 'main:fix/email');
  return dir;
}

async function solo(dir: string) {
  const store = new Store(initialState('test', 'ask'));
  const client = new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'kay', shares: [], agent: true }, reconnect: false });
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [dir], hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const session = new Session({
    client,
    store,
    shares: new ShareService([]),
    agentCwd: base,
    workspaces,
    terminals,
    hasGh: async () => false,
    findPr: async () => undefined,
    open: () => undefined,
    desktopNotify: () => undefined,
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    saveSettings: () => undefined,
    createAgent: (): AgentBackend => ({
      nameTask: async () => 'named',
      run: async (input) => {
        runs.push(input);
        return 'Looked.';
      },
    }),
  });
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  const pid = workspaces.list.find((p) => p.root)!.id;
  return { session, state: store.getState, runs, pid };
}

type Head = { number: number; branch: string; base: string };
type Card = Extract<ReturnType<Store['getState']>['log'][number], { type: 'agent' }>;
const cards = (state: () => ReturnType<Store['getState']>, channel: string): Card[] => state().log.filter((l): l is Card => l.channel === channel && l.type === 'agent');

describe('writing in a worktree while it is being made', () => {

  it('its card says the message was not sent when the worktree can’t be made', { timeout: 20_000 }, async () => {
    const kay = await solo(repo());
    let fail!: (err: Error) => void;
    const job = kay.session.workspaces!.openPull(kay.pid, 12, () => new Promise<Head>((_, reject) => (fail = reject)), { id: 'wt-0123456789ad' });
    const channel = 'ws:wt-0123456789ad';
    await waitFor(() => kay.session.workspaces!.isMaking(channel), 2000);
    kay.session.submit('Review this pull request', { channel });
    fail(new Error('gh is not signed in'));
    await expect(job).rejects.toThrow('gh is not signed in');
    await waitFor(() => cards(kay.state, channel)[0]?.status === 'error', 2000);
    expect(cards(kay.state, channel)[0]!.text).toMatch(/The worktree couldn’t be made, so this wasn’t sent/);
    expect(kay.session.host.stepsFor(channel, cards(kay.state, channel)[0]!.id).steps[0]).toMatchObject({ status: 'error' });
    expect(kay.runs).toHaveLength(0);
  });
});

describe('held asks', () => {
  it('go in the order they were written, a turn after the worktree is made', () => {
    const later: Array<() => void> = [];
    const held = new HeldAsks((run) => void later.push(run));
    const done: string[] = [];
    held.hold('wt-1', { go: () => done.push('a'), drop: () => done.push('drop a') });
    held.hold('wt-1', { go: () => done.push('b'), drop: () => done.push('drop b') });
    held.hold('wt-2', { go: () => done.push('other'), drop: () => done.push('drop other') });
    expect(held.count('wt-1')).toBe(2);
    held.release('wt-1', true);
    // Whatever made it asks its own first message first.
    expect(done).toEqual([]);
    later.splice(0).forEach((run) => run());
    expect(done).toEqual(['a', 'b']);
    expect(held.count('wt-1')).toBe(0);
    held.release('wt-2', false);
    later.splice(0).forEach((run) => run());
    expect(done).toEqual(['a', 'b', 'drop other']);
  });
});
