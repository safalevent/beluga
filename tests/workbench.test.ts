import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import type { PullRequest } from '../src/core/work-store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { runId, setupId } from '../src/core/workbench.js';
import { attach, waitFor } from './helpers.js';
import { posixSh } from '../src/terminal/pty.js';
import { canClone } from '../src/workspaces/clone-tree.js';

/** Windows' runners make worktrees and start Git Bash several times slower. */
const SLOW = process.platform === 'win32' ? 3 : 1;

/** bash, or Git Bash on Windows. */
const BASH = process.platform === 'win32' ? (posixSh() ?? 'bash') : '/bin/bash';

const keys = deriveKeys(generateSecret());
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];
const home = process.env.BELUGA_HOME;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-bench-')));
  process.env.BELUGA_HOME = path.join(base, 'klaud-home');
  terminals = new TerminalManager();
});

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  process.env.BELUGA_HOME = home;
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

function repo(files: Record<string, string> = {}): string {
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(base, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(dir, 'README.md'), '# app\n');
  for (const [f, c] of Object.entries(files)) writeFileSync(path.join(dir, f), c);
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}

async function solo(dir: string, opts: { findPr?: (d: string, b: string) => Promise<PullRequest | undefined>; script?: (i: AgentRunInput) => Promise<string>; fixSetup?: AgentBackend['fixSetup']; agent?: Partial<AgentBackend> } = {}) {
  const store = new Store(initialState('test', 'ask'));
  const client = new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'kay', shares: [], agent: true }, reconnect: false });
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [dir], hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const desktop: string[] = [];
  const opened: string[] = [];
  const session = new Session({
    client,
    store,
    shares: new ShareService([]),
    agentCwd: base,
    workspaces,
    terminals,
    hasGh: async () => true,
    findPr: opts.findPr ?? (async () => undefined),
    open: (t) => void opened.push(t),
    desktopNotify: (n) => void desktop.push(n.title),
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    saveSettings: () => undefined,
    createAgent: (): AgentBackend => ({
      run: async (input) => {
        runs.push(input);
        input.onEvent('usage', JSON.stringify({ input: 1000, output: 200, cacheRead: 5000, cacheWrite: 300, cost: 0.05, session: 's1' }));
        return opts.script ? opts.script(input) : 'done';
      },
      ...(opts.fixSetup ? { fixSetup: opts.fixSetup } : {}),
      ...opts.agent,
    }),
  });
  const screen = attach(session);
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  return { session, store, state: store.getState, screen: screen.store, runs, workspaces, desktop, opened, bench: session.workbench! };
}

const projectOf = (w: WorkspaceManager) => w.list.find((p) => p.root)!;

describe('setup and run scripts', () => {
  it('runs the setup command in every new worktree, in its terminal, and reports the result', async () => {
    hub = await startHub({ keys });
    const dir = repo({ 'klaud.json': JSON.stringify({ scripts: { setup: 'echo installing && touch .ready', run: 'echo serving; sleep 30' } }) });
    const kay = await solo(dir);
    expect(projectOf(kay.workspaces).scripts?.setup).toEqual({ command: 'echo installing && touch .ready', source: 'klaud.json' });
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'feature');
    // It comes from the repository, so the first time it asks; "always" remembers this command.
    await waitFor(() => kay.state().approvals.length === 1, 4000);
    expect(kay.state().approvals[0]?.title).toBe("app's klaud.json wants to run its setup in new worktrees");
    // Asked about that worktree: its notification opens its chat, not Your Mac.
    expect(kay.state().approvals[0]?.channel).toBe(`ws:${ws!.id}`);
    kay.session.answerApproval('always');
    // A new worktree and a login shell can take a while on a busy CI runner: generous waits. Flaky on
    // CI's Linux runner only (its shell stopped with no output): if it hangs again, say how it ended.
    await waitFor(() => kay.state().setup[ws!.id]?.status === 'done', SLOW * 20_000).catch((err: unknown) => {
      const term = terminals.get(setupId(ws!.id));
      throw new Error(`${String(err)}: ${JSON.stringify({ setup: kay.state().setup[ws!.id], exited: term?.exited, terminal: term?.backlog().slice(-300) })}`);
    });
    const next = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'second');
    await waitFor(() => kay.state().setup[next!.id]?.status === 'done', SLOW * 20_000);
    expect(kay.state().approvals).toHaveLength(0);
    const setup = terminals.get(setupId(ws!.id))!;
    expect(setup.backlog()).toContain('installing');

    const run = kay.bench.run(ws!.id)!;
    await waitFor(() => run.backlog().includes('serving'), 20_000);
    expect(kay.bench.run(ws!.id)).toBe(run); // already running: the same session
    kay.bench.stopRun(ws!.id);
    await waitFor(() => !terminals.get(runId(ws!.id))?.running, 8000);
  }, 90_000);

  it.skipIf(process.platform === 'win32')('reuses the main folder’s installed packages, and installs from scratch when setup fails with them (BLG-1065)', async () => {
    hub = await startHub({ keys });
    const lock = JSON.stringify({ name: 'app', lockfileVersion: 3, packages: { '': { name: 'app' }, 'node_modules/left-pad': { version: '1.3.0' } } });
    // The first setup in a worktree with the reused packages fails (as if they didn't fit); from scratch it works.
    const setup = 'if [ -f node_modules/left-pad/index.js ]; then echo "with the reused ones"; exit 4; fi; touch .ready';
    const dir = repo({ 'package-lock.json': lock, 'package.json': '{"name":"app"}', '.gitignore': 'node_modules/\n', 'klaud.json': JSON.stringify({ scripts: { setup } }) });
    // Only where the disk clones (a Mac always does; Linux on btrfs or XFS).
    const clones = (await canClone(dir, path.join(base, 'home', 'workspaces'))).ok;
    if (process.platform !== 'darwin' && !clones) return;
    expect(clones).toBe(true);
    mkdirSync(path.join(dir, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
    writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/left-pad': { version: '1.3.0' } } }));
    const kay = await solo(dir);
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'reuse');
    await waitFor(() => kay.state().approvals.length === 1, 4000);
    kay.session.answerApproval('yes');
    await waitFor(() => kay.state().setup[ws!.id]?.status === 'done', SLOW * 20_000).catch((err: unknown) => {
      throw new Error(`${String(err)}: ${JSON.stringify({ setup: kay.state().setup[ws!.id], terminal: terminals.get(setupId(ws!.id))?.backlog().slice(-400) })}`);
    });
    expect(existsSync(path.join(ws!.path, '.ready'))).toBe(true);
    // What was reused went before it ran again.
    expect(existsSync(path.join(ws!.path, 'node_modules'))).toBe(false);
    expect(terminals.get(setupId(ws!.id))!.backlog()).not.toContain('Reused node_modules');

    // When it fits, it stays, and the terminal says where it came from.
    rmSync(path.join(dir, 'klaud.json'));
    kay.bench.setScript(projectOf(kay.workspaces).id, 'setup', 'test -f node_modules/left-pad/index.js && touch .ready');
    const next = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'reuse-two');
    await waitFor(() => kay.state().setup[next!.id]?.status === 'done', SLOW * 20_000).catch((err: unknown) => {
      throw new Error(`${String(err)}: ${JSON.stringify({ setup: kay.state().setup[next!.id], terminal: terminals.get(setupId(next!.id))?.backlog().slice(-400) })}`);
    });
    expect(terminals.get(setupId(next!.id))!.backlog()).toContain('Reused node_modules from the main folder (same package-lock.json)');
    expect(existsSync(path.join(next!.path, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
  }, 90_000);

  it('when setup fails, Claude works out the right one: it runs now and next time', async () => {
    hub = await startHub({ keys });
    const dir = repo({ 'Makefile': 'setup:\n\ttouch .ready\n' });
    const asked: string[] = [];
    const kay = await solo(dir, { fixSetup: async (_d, failed, output) => (asked.push(`${failed}|${output.includes('nope')}`), { command: 'touch .ready' }) });
    const id = projectOf(kay.workspaces).id;
    kay.bench.setScript(id, 'setup', 'echo nope && exit 2');
    await waitFor(() => projectOf(kay.workspaces).scripts?.setup?.command === 'echo nope && exit 2', 4000);
    const ws = await kay.session.workspaces!.newWorktree(id, 'learn');
    await waitFor(() => kay.state().setup[ws!.id]?.status === 'done', 8000);
    expect(kay.state().setup[ws!.id]?.command).toBe('touch .ready');
    expect(asked).toEqual(['echo nope && exit 2|true']);
    await waitFor(() => projectOf(kay.workspaces).scripts?.setup?.command === 'touch .ready', 4000);
  });

  it("a project's first new worktree has Claude work out its commands, once, and they're kept as Claude's", async () => {
    hub = await startHub({ keys });
    const dir = repo({ 'main.sh': 'echo hi' });
    const looked: Array<{ setup: boolean; run: boolean }> = [];
    let answer!: () => void;
    const answered = new Promise<void>((r) => (answer = r));
    const kay = await solo(dir, {
      agent: {
        workOutScripts: async (_d, want) => (looked.push(want), await answered, { setup: { command: 'touch .ready' }, run: { command: 'echo serving; sleep 30' } }),
      },
    });
    const id = projectOf(kay.workspaces).id;
    expect(projectOf(kay.workspaces).scripts).toEqual({});
    // Two while Claude is still looking still make one look.
    const one = await kay.session.workspaces!.newWorktree(id, 'one');
    const two = await kay.session.workspaces!.newWorktree(id, 'two');
    await waitFor(() => looked.length === 1, 4000);
    expect(looked).toEqual([{ setup: true, run: true }]);
    answer();
    await waitFor(() => projectOf(kay.workspaces).scripts?.run?.source === 'claude', 4000);
    expect(projectOf(kay.workspaces).scripts).toMatchObject({ setup: { command: 'touch .ready', source: 'claude' }, run: { command: 'echo serving; sleep 30', source: 'claude' } });
    // Your agent asks you nothing before commands (the default), so its setup starts by itself.
    // Flaky on CI's runners only (BLG-268 PR): if it hangs again, say how far each worktree got.
    await waitFor(() => kay.state().setup[one!.id]?.status === 'done' && kay.state().setup[two!.id]?.status === 'done', 20_000).catch((err: unknown) => {
      const at = (id: string) => ({ setup: kay.state().setup[id], listed: Boolean(kay.workspaces.find(id)), exited: terminals.get(setupId(id))?.exited, terminal: terminals.get(setupId(id))?.backlog().slice(-300) });
      throw new Error(`${String(err)}: ${JSON.stringify({ one: at(one!.id), two: at(two!.id), approvals: kay.state().approvals.map((a) => a.title) })}`);
    });
    expect(kay.state().approvals).toEqual([]);
    expect(kay.state().setup[one!.id]?.command).toBe('touch .ready');
    // Told to ask from now on: the same command asks, as its start without a card was no yes to remember.
    kay.session.setPrefs({ selfApproval: 'ask' });
    const three = await kay.session.workspaces!.newWorktree(id, 'three');
    await waitFor(() => kay.state().approvals.length === 1, 4000);
    expect(kay.state().approvals[0]).toMatchObject({ title: "Claude worked out app's setup for new worktrees", channel: `ws:${three!.id}` });
    expect(await kay.bench.setupForRun(three!.id)!.status!(true)).toContain('waits for the owner');
    expect(kay.state().setup[three!.id]).toBeUndefined();
    kay.session.answerApproval('always');
    await waitFor(() => kay.state().setup[three!.id]?.status === 'done', 20_000);
    // Remembered: the next worktree just sets up, without asking you or Claude again.
    const four = await kay.session.workspaces!.newWorktree(id, 'four');
    await waitFor(() => kay.state().setup[four!.id]?.status === 'done', 20_000);
    expect(kay.state().approvals).toEqual([]);
    // Set by your agent among files of someone below Full trust (a fork of theirs too): it asks, though you're asked nothing else.
    kay.session.setPrefs({ selfApproval: 'never' });
    const theirs = await kay.workspaces.createWorktree(id, 'theirs');
    kay.workspaces.setOthersFiles(theirs.id);
    const forked = await kay.workspaces.fork(theirs.id, 'forked');
    kay.bench.setupForRun(forked.id)!.set('touch .theirs', 'more');
    const five = await kay.session.workspaces!.newWorktree(id, 'five');
    await waitFor(() => kay.state().approvals.length === 1, 4000);
    expect(kay.state().approvals[0]?.detail).toContain('touch .theirs');
    expect(kay.state().setup[five!.id]).toBeUndefined();
    kay.session.answerApproval('no');
    // Set in a worktree of yours, it starts.
    kay.bench.setupForRun(five!.id)!.set('touch .mine', 'more');
    const six = await kay.session.workspaces!.newWorktree(id, 'six');
    await waitFor(() => kay.state().setup[six!.id]?.command === 'touch .mine', 20_000);
    expect(kay.state().approvals).toEqual([]);
    expect(looked).toHaveLength(1);
    // Setting one yourself makes it yours.
    kay.bench.setScript(id, 'run', 'echo mine');
    await waitFor(() => projectOf(kay.workspaces).scripts?.run?.source === 'yours', 4000);
    expect(projectOf(kay.workspaces).scripts?.setup?.source).toBe('claude');
  }, 90_000);

  it('lets you set the commands for yourself or for the team (beluga.json)', async () => {
    hub = await startHub({ keys });
    const dir = repo({ 'package-lock.json': '{}', 'package.json': JSON.stringify({ scripts: { dev: 'vite' } }) });
    const kay = await solo(dir);
    const id = projectOf(kay.workspaces).id;
    expect(projectOf(kay.workspaces).scripts).toMatchObject({ setup: { command: 'npm install', source: 'detected' }, run: { command: 'npm run dev', source: 'detected' } });
    kay.bench.setScript(id, 'setup', 'npm ci');
    await waitFor(() => projectOf(kay.workspaces).scripts?.setup?.source === 'yours', 4000);
    kay.bench.shareScripts(id);
    await waitFor(() => projectOf(kay.workspaces).scripts?.setup?.command === 'npm ci', 4000);
    expect(JSON.parse(readFileSync(path.join(dir, 'beluga.json'), 'utf8'))).toEqual({ scripts: { setup: 'npm ci', run: 'npm run dev' } });
  });
});

describe('pull requests', () => {
  it('asks Claude with your PR instructions, then follows the PR and its checks', async () => {
    hub = await startHub({ keys });
    const dir = repo();
    let pr: PullRequest | undefined;
    const kay = await solo(dir, { findPr: async () => pr });
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'auth');
    kay.bench.createPr(ws!.id, 'mention the migration');
    await waitFor(() => kay.runs.length === 1, 4000);
    expect(kay.runs[0]?.prompt).toContain('gh pr create --base main --head beluga/auth');
    expect(kay.runs[0]?.prompt).toContain('For this pull request, also: mention the migration');
    expect(kay.runs[0]?.prompt).toContain('## Why');

    kay.screen.dispatch({ type: 'view', view: { kind: 'overview' } });
    pr = { number: 7, url: 'https://github.com/x/app/pull/7', state: 'OPEN', title: 'Add auth', draft: false, checks: 'pending' };
    await kay.bench.refreshPrs(ws!.id);
    expect(kay.state().prs[ws!.id]?.number).toBe(7);
    await waitFor(() => kay.state().inbox.some((n) => n.title === 'Pull request #7 is open for auth'), 4000);
    pr = { ...pr, checks: 'failing' };
    await kay.bench.refreshPrs(ws!.id);
    await waitFor(() => kay.state().inbox.some((n) => n.title === 'Checks failing on PR #7'), 4000);
    kay.bench.fixChecks(ws!.id);
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(kay.runs[1]?.prompt).toContain('gh run view --log-failed');
    kay.bench.openPr(ws!.id);
    expect(kay.opened).toEqual(['https://github.com/x/app/pull/7']);
  });
});

describe('workspace conversations', () => {
  it("keeps what you sent a workspace before opening it", async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const ws = await kay.workspaces.createWorktree(projectOf(kay.workspaces).id, 'later');
    await kay.session.workspaces!.refresh();
    kay.session.askOwnClaude('fix the flaky test', `ws:${ws.id}`);
    await waitFor(() => kay.runs.length === 1, 4000);
    kay.session.workspaces!.open(ws.id);
    expect(kay.state().log.some((l) => l.channel === `ws:${ws.id}` && l.type === 'chat' && l.text === 'fix the flaky test')).toBe(true);
  });

  it('stops its terminals when a workspace is archived', async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'shelly');
    expect(kay.bench.shell(ws!.id)?.running).toBe(true);
    expect(await kay.session.workspaces!.archive(ws!.id, true)).toBe(true);
    expect(kay.bench.terminals?.get(ws!.id)).toBeUndefined();
  });
});

describe('models, usage, space and search', () => {
  it('keeps each conversation’s own effort: another chat’s pick never changes it', async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const project = projectOf(kay.workspaces).id;
    const a = (await kay.session.workspaces!.newWorktree(project, 'a'))!;
    const b = (await kay.session.workspaces!.newWorktree(project, 'b'))!;
    kay.bench.setEffort(`ws:${a.id}`, 'max');
    kay.bench.setEffort(`ws:${b.id}`, 'low');
    // The default for new conversations moves; the two chats keep theirs.
    kay.bench.setEffort(undefined, 'high');
    expect(kay.state().prefs.effort).toBe('high');
    kay.session.askOwnClaude('hard', `ws:${a.id}`);
    await waitFor(() => kay.runs.length === 1, 4000);
    kay.session.askOwnClaude('quick', `ws:${b.id}`);
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(kay.runs.map((r) => r.effort)).toEqual(['max', 'low']);
    // Auto in one chat is Auto there, whatever the default says.
    kay.bench.setEffort(`ws:${b.id}`, 'auto');
    expect(kay.workspaces.find(b.id)?.effort).toBeNull();
    kay.session.askOwnClaude('again', `ws:${b.id}`);
    await waitFor(() => kay.runs.length === 3, 4000);
    expect(kay.runs[2]?.effort).toBeUndefined();
  });

  it('searches open, saved and archived conversations', async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const p = projectOf(kay.workspaces);
    const a = await kay.session.workspaces!.newWorktree(p.id, 'payments');
    const b = await kay.session.workspaces!.newWorktree(p.id, 'docs');
    kay.workspaces.saveHistory(b!.id, [{ id: 'x', type: 'chat', channel: `ws:${b!.id}`, from: 'z', name: 'bob', text: 'the Stripe webhook retries', ts: 5, byAgent: false }]);
    kay.session.askOwnClaude('wire the stripe webhook', `ws:${a!.id}`);
    await waitFor(() => kay.runs.length === 1, 4000);
    kay.bench.search('STRIPE webhook');
    const hits = kay.state().search.hits;
    expect(hits.map((h) => h.place)).toEqual(['app › payments', 'app › docs']);
    kay.bench.openHit(1);
    expect(kay.screen.getState().view).toMatchObject({ kind: 'workspace', id: b!.id });
    kay.bench.search('nothing like this');
    expect(kay.state().search.hits).toEqual([]);
    // An archived worktree is found by its name too, and says so.
    await kay.session.workspaces!.archive(b!.id);
    kay.bench.search('docs');
    expect(kay.state().search.hits[0]).toMatchObject({ channel: `ws:${b!.id}`, title: 'docs', archived: true, count: 0 });
  });

  it("doesn't find a deleted workspace's conversation, even one still open", async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'gone');
    kay.session.askOwnClaude('the Roberto handoff', `ws:${ws!.id}`);
    await waitFor(() => kay.runs.length === 1, 4000);
    kay.bench.search('roberto');
    expect(kay.state().search.hits.length).toBeGreaterThan(0);
    await kay.session.workspaces!.remove(ws!.id);
    expect(kay.state().log.some((l) => l.channel === `ws:${ws!.id}`)).toBe(false);
    // What comes back late through the room (the hub's echo of your message, its run's last words),
    // as it does on a slow computer: it never brings the conversation back.
    const late = kay.session as unknown as { handle(msg: { id: string; from: string; ts: number; sentAt: number; body: object }): Promise<void> };
    const self = kay.state().self!.peerId;
    await late.handle({ id: 'late-1', from: self, ts: Date.now(), sentAt: Date.now(), body: { kind: 'chat', mid: 'm-late', text: 'the Roberto handoff', channel: `ws:${ws!.id}`, byAgent: false } });
    await late.handle({ id: 'late-2', from: self, ts: Date.now(), sentAt: Date.now(), body: { kind: 'agent_event', requestId: 'r-late', requester: self, event: 'done', text: 'Roberto, done', channel: `ws:${ws!.id}` } });
    expect(kay.state().log.some((l) => l.channel === `ws:${ws!.id}`)).toBe(false);
    kay.bench.search('roberto');
    expect(kay.state().search.hits).toEqual([]);
    // Words left behind for one that's gone some other way (its project removed): not listed either.
    kay.store.dispatch({ type: 'log_upsert', channel: 'ws:wt-vanished', items: [{ id: 'y', type: 'chat', channel: 'ws:wt-vanished', from: 'z', name: 'bob', text: 'Roberto again', ts: 6, byAgent: false }] });
    kay.bench.search('roberto');
    expect(kay.state().search.hits).toEqual([]);
  });

  it('deleting or archiving a worktree stops the Claude working in it, and nothing lands in its conversation after', async () => {
    hub = await startHub({ keys });
    // A Claude that works until it's stopped (a slow one: Windows' runners showed it, BLG-728).
    const stopped: string[] = [];
    const kay = await solo(repo(), {
      script: (i) =>
        new Promise((resolve) => {
          const t = setTimeout(() => resolve('finished anyway'), 20_000);
          i.signal.addEventListener('abort', () => (clearTimeout(t), stopped.push(i.prompt), resolve('stopped')));
        }),
    });
    const p = projectOf(kay.workspaces);
    for (const [name, leave] of [
      ['deleted', (id: string) => kay.session.workspaces!.remove(id)],
      ['archived', (id: string) => kay.session.workspaces!.archive(id)],
    ] as const) {
      const ws = await kay.session.workspaces!.newWorktree(p.id, name);
      kay.session.askOwnClaude(`work in ${name}`, `ws:${ws!.id}`);
      await waitFor(() => kay.runs.some((r) => r.prompt.includes(`work in ${name}`)), 4000);
      await leave(ws!.id);
      expect(stopped.some((x) => x.includes(`work in ${name}`))).toBe(true);
      expect(kay.session.host.runningIn(`ws:${ws!.id}`)).toBe(false);
      if (name === 'deleted') {
        await new Promise((r) => setTimeout(r, 100));
        expect(kay.state().log.filter((l) => l.channel === `ws:${ws!.id}`)).toEqual([]);
        // Its run's last words, echoed back by the hub after the clear (on a slow computer): they don't land either.
        const self = kay.session.selfId;
        kay.session.send({ kind: 'agent_event', requestId: 'late', requester: self, event: 'error', text: 'Stopped: its worktree was deleted', channel: `ws:${ws!.id}` }, { to: self });
        kay.session.send({ kind: 'agent_event', requestId: 'marker', requester: self, event: 'error', text: 'after', channel: 'room' }, { to: self });
        await waitFor(() => kay.state().log.some((l) => l.channel === 'room' && 'text' in l && l.text === 'after'), 4000);
        expect(kay.state().log.some((l) => l.channel === `ws:${ws!.id}`)).toBe(false);
      }
    }
  });
});

describe('your shell, its names and your variables', () => {
  it('starts shells the way you set them up, with your variables, and names them for every screen', async () => {
    hub = await startHub({ keys });
    const dir = repo();
    const kay = await solo(dir);
    const project = projectOf(kay.workspaces);
    await waitFor(() => kay.state().projects.some((p) => p.id === project.id), 4000);
    kay.session.setPrefs({ shell: BASH, shellLogin: false, shellArgs: ['--norc', '--noprofile'] });
    kay.session.env.set(undefined, [{ key: 'KLAUD_T_MINE', value: 'mine' }, { key: 'KLAUD_T_BOTH', value: 'mine' }]);
    kay.session.env.set(project.id, [{ key: 'KLAUD_T_BOTH', value: 'project' }]);
    const shell = kay.bench.globalShell('shell:1', dir)!;
    shell.run('echo "got:$KLAUD_T_MINE:$KLAUD_T_BOTH:$0"');
    await waitFor(() => shell.backlog().includes('got:mine:project:'), 8000);
    expect(shell.shell).toBe(BASH);

    // Setup and run commands get them too (alongside Beluga's own).
    const ws = await kay.session.workspaces!.newWorktree(project.id, 'envy');
    kay.bench.setScript(project.id, 'run', 'echo "run:$KLAUD_T_BOTH:$KLAUD_WORKSPACE_NAME"; sleep 5');
    await waitFor(() => kay.workspaces.list.find((p) => p.id === project.id)?.scripts?.run?.source === 'yours', 4000);
    const run = kay.bench.run(ws!.id)!;
    await waitFor(() => run.backlog().includes('run:project:envy'), 8000);

    // Changing them marks what's still running with the old ones; a restart gives it the new ones (and keeps its name).
    expect(kay.state().termEnvStale).toEqual([]);
    kay.bench.renameTerminal('shell:1', 'mine');
    kay.session.env.set(undefined, [{ key: 'KLAUD_T_MINE', value: 'changed' }, { key: 'KLAUD_T_BOTH', value: 'mine' }]);
    await waitFor(() => kay.state().termEnvStale.includes('shell:1') && kay.state().termEnvStale.includes(`${ws!.id}:run`), 4000);
    const again = kay.bench.restartTerminal('shell:1')!;
    expect(kay.state().termEnvStale).not.toContain('shell:1');
    expect(kay.state().termNames['shell:1']).toBe('mine');
    again.run('echo "now:$KLAUD_T_MINE"');
    await waitFor(() => again.backlog().includes('now:changed'), 8000);
    kay.bench.stopRun(ws!.id);
    await waitFor(() => !kay.state().termEnvStale.includes(`${ws!.id}:run`), 4000);

    kay.bench.renameTerminal('shell:1', '  logs\n');
    expect(kay.state().termNames['shell:1']).toBe('logs');
    kay.bench.renameTerminal('shell:1', '');
    expect(kay.state().termNames['shell:1']).toBeUndefined();
    kay.bench.renameTerminal('shell:1', 'tail');
    kay.bench.closeTerminal('shell:1');
    expect(kay.state().termNames).toEqual({});
  });
});
