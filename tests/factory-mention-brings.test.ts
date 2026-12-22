import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { runAsAsker } from '../src/core/client-context.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { AccessBook, memberRefuses, workOwner } from '../src/factory/access.js';
import { EnvWaits } from '../src/factory/env-waits.js';
import { attachMemberPolicy } from '../src/factory/host.js';
import { FactoryQueue } from '../src/factory/queue.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { encodeFrame, parseClientFrame } from '../src/ipc/protocol.js';
import { BringCourier } from '../src/machines/bring-courier.js';
import { mentionedProjects } from '../src/machines/bring-mentioned.js';
import { MachineDoor } from '../src/machines/door.js';
import { EnvSend, type EnvSendAsk } from '../src/machines/env-send.js';
import type { Machines } from '../src/machines/machines.js';
import { attachMachines } from '../src/machines/registry.js';
import type { PlaceMention } from '../src/shared/place-mentions.js';
import { attachCloneEnv, hostReadyDeps, readyingOf } from '../src/machines/ready.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { type BringProject, projectsTagged } from '../src/shared/bring.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';

/**
 * A message to a factory's agent that @mentions a project of the sender's computer: the project gets
 * there first (a real clone, from a folder standing in for GitHub), then the agent works on it in
 * the same chat.
 */

const ADA = 'ada-peer-id-0123456789';
const keys = deriveKeys(generateSecret());
const kept = { BELUGA_HOME: process.env.BELUGA_HOME, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-bring-')));
  // The factory's own home: its projects folder is made in it.
  Object.assign(process.env, { BELUGA_HOME: path.join(base, 'beluga-home'), HOME: path.join(base, 'home'), USERPROFILE: path.join(base, 'home') });
  mkdirSync(path.join(base, 'home'));
  terminals = new TerminalManager();
  hub = await startHub({ keys });
}, 30_000);

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  for (const [k, v] of Object.entries(kept)) v === undefined ? delete process.env[k] : (process.env[k] = v);
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

/** acme/<name> on "GitHub", and a copy of it in `dir` whose origin is its GitHub address. */
function repo(name: string, dir: string): string {
  const remote = path.join(base, 'github', `${name}.git`);
  mkdirSync(remote, { recursive: true });
  git(remote, 'init', '--bare', '-q', '-b', 'main');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  git(dir, 'push', '-q', remote, 'main');
  git(dir, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
}

/** What the sender's computer says with the words (its projects: each folder by its name). */
const said = async (text: string, ...dirs: string[]): Promise<BringProject[]> => saidWith(undefined, text, ...dirs);
const saidWith = async (courier: BringCourier | undefined, text: string, ...dirs: string[]): Promise<BringProject[]> =>
  (await mentionedProjects(text, { projects: () => dirs.map((root) => ({ name: path.basename(root), root })), friends: () => [], ...(courier ? { offer: (r, pl) => courier.offer(r, pl) } : {}) })) ?? [];

async function factory(projects: string[], agent?: (input: AgentRunInput) => Promise<string>) {
  const store = new Store(initialState('test', 'auto'));
  const wsStore = new WorkspaceStore(path.join(base, 'ws'));
  wsStore.saveConfig({ roots: [], projects, hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const session = new Session({
    client: new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'lucebox', shares: [], agent: true }, reconnect: false }),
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
    createAgent: (): AgentBackend => ({ nameTask: async () => 'tiny-change', run: async (input) => (runs.push(input), (await agent?.(input)) ?? 'Done.') }),
  });
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  // Ada's sign-in there: her clones of github.com/acme come from the folder standing in for it.
  attachCloneEnv(session, (asker) => (asker === ADA ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${pathToFileURL(path.join(base, 'github')).href}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/acme/' } : undefined));
  const as = <T>(work: () => T): T => runAsAsker({ kind: 'member', id: ADA, name: 'Ada' } as never, work);
  return {
    session,
    runs,
    state: store.getState,
    names: () => store.getState().projects.filter((p) => p.root).map((p) => p.name),
    lines: () => store.getState().log.flatMap((l) => ('text' in l ? [l.text] : [])),
    /** A new chat (with no project, unless one is named), as the app starts one there. */
    newChat: (text: string, bring: BringProject[], project?: string) => as(() => HANDLERS['workspaces.startChat'](session, store.getState().projects.find((p) => p.name === project)?.id ?? 'chats', text, null, { bring })) as Promise<{ id: string }>,
    newWorktree: (text: string, bring: BringProject[], project: string) => as(() => HANDLERS['workspaces.startWorktree'](session, store.getState().projects.find((p) => p.name === project)!.id, text, { bring })),
    /** Ada's computer: it sends what it offered with a message. */
    courier: () => new BringCourier({ call: async (_m, method, args) => as(() => (HANDLERS as unknown as Record<string, (s: Session, ...a: unknown[]) => unknown>)[method]!(session, ...args)), backoffMs: [5] }),
    submit: (id: string, text: string, bring: BringProject[]) => as(() => HANDLERS['session.submit'](session, text, { channel: `ws:${id}`, bring })),
  };
}

const ASK = 'in @transkribe change a little thing in the readme';

describe('a factory chat that @mentions a project of the sender’s computer', () => {
  it('a new chat with no project: the project gets there, and the same chat works in it', { timeout: 60_000 }, async () => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    writeFileSync(path.join(mine, 'notes.md'), 'not pushed');
    // Whose run each is (BLG-1701): Ada's, also the one that goes on in the worktree.
    const whose: unknown[] = [];
    const f: Awaited<ReturnType<typeof factory>> = await factory([repo('ratel', path.join(base, 'there', 'ratel'))], async (input) => (whose.push(f.session.host.memberRun(input.channel!)?.member), input.place?.autoEdit && input.place.cwd.includes('transkribe') ? 'Changed it.' : ((await input.continueInWorktree?.('change the readme', { project: 'transkribe' })) ?? 'no tool')));
    const chat = await f.newChat(ASK, await said(ASK, mine));
    // Shown at once, with the project as its card's first step; nobody asked yet.
    expect(f.runs).toHaveLength(0);
    await waitFor(() => f.runs.length > 0, 30_000);
    expect(f.names()).toContain('transkribe');
    expect(f.runs[0]!.prompt).toContain('is the project "transkribe" here');
    await waitFor(() => f.state().projects.find((p) => p.name === 'transkribe')?.workspaces.some((w) => w.chat === chat.id), 20_000);
    expect(f.lines().filter((l) => l === ASK)).toHaveLength(1);
    await waitFor(() => whose.length === 2, 20_000);
    expect(whose).toEqual([ADA, ADA]);
    // Work that isn't pushed is said, not dropped quietly.
    expect(f.lines().some((l) => l.includes('1 changed file'))).toBe(true);
  });

  it('a later turn, in another project’s chat: one that is there under another name is used, not cloned again', { timeout: 60_000 }, async () => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    const there = path.join(base, 'there', 'speech');
    execFileSync('git', ['clone', '-q', path.join(base, 'github', 'transkribe.git'), there]);
    git(there, 'remote', 'set-url', 'origin', 'git@github.com:acme/transkribe.git');
    const f = await factory([there, repo('ratel', path.join(base, 'there', 'ratel'))]);
    const chat = await f.newChat('hello', [], 'ratel');
    expect(f.state().projects.find((p) => p.name === 'ratel')?.workspaces.some((w) => w.id === chat.id)).toBe(true);
    await waitFor(() => f.runs.length === 1, 10_000);
    f.submit(chat.id, ASK, await said(ASK, mine));
    // Written while it waits: goes after it.
    f.submit(chat.id, 'and keep it short', []);
    await waitFor(() => f.runs.length === 3, 10_000);
    expect(f.names().sort()).toEqual(['ratel', 'speech']);
    expect(f.runs[1]!.prompt).toContain('@transkribe is the project "speech" here');
    expect(f.runs[2]!.prompt).toContain('and keep it short');
  });

  it('one that can’t come says why once, and the agent isn’t asked', { timeout: 60_000 }, async () => {
    const f = await factory([]);
    const gone = await f.newChat('look at @gone', [{ name: 'gone', origin: 'https://github.com/acme/gone.git' }]);
    // Written while it waits, and leaning on it: it doesn't go alone.
    f.submit(gone.id, 'and keep it short', []);
    await f.newChat('look at @local', [{ name: 'local' }]);
    await waitFor(() => f.lines().some((l) => l.includes('gone couldn’t be brought to')) && f.lines().some((l) => l.includes('local has no git remote')) && f.lines().some((l) => l.startsWith('Not sent:')), 30_000);
    expect(f.runs).toHaveLength(0);
    expect(f.names()).toEqual([]);
  });

  it('one with no remote, and one whose clone is refused, come from the sender’s computer, and the chat goes on', { timeout: 60_000 }, async () => {
    const local = repo('local', path.join(base, 'mac', 'local'));
    git(local, 'remote', 'remove', 'origin');
    writeFileSync(path.join(local, 'draft.md'), 'not committed');
    const closed = repo('closed', path.join(base, 'mac', 'closed'));
    git(closed, 'remote', 'set-url', 'origin', 'https://github.com/acme/no-such.git');
    const f = await factory([]);
    const courier = f.courier();
    const text = 'compare @local with @closed';
    const bring = await saidWith(courier, text, local, closed);
    await f.newChat(text, bring);
    courier.follow('lucebox', bring.map((p) => p.offer!.id));
    await waitFor(() => f.runs.length > 0, 40_000);
    expect(f.names().sort()).toEqual(['closed', 'local']);
    expect(f.runs[0]!.prompt).toContain('no git remote here: don’t push');
    expect(f.runs[0]!.prompt).toContain('git cherry-pick --no-commit ');
    expect(f.lines().filter((l) => l.includes('from your computer ('))).toHaveLength(2);
  });

  it('one it can clone starts from the sender’s version: a new worktree has the commits not pushed and the changes not committed', { timeout: 60_000 }, async () => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    const there = path.join(base, 'there', 'transkribe');
    execFileSync('git', ['clone', '-q', path.join(base, 'github', 'transkribe.git'), there]);
    git(there, 'remote', 'set-url', 'origin', 'https://github.com/acme/transkribe.git');
    writeFileSync(path.join(mine, 'pushed-not.md'), 'mine');
    git(mine, 'add', '.');
    git(mine, 'commit', '-q', '-m', 'not pushed');
    writeFileSync(path.join(mine, 'README.md'), '# changed\n');
    writeFileSync(path.join(mine, '.env'), 'KEY=secret-value');
    const main = git(there, 'rev-parse', 'HEAD');
    const f: Awaited<ReturnType<typeof factory>> = await factory([there], async (input) => (input.place?.autoEdit ? 'Looked.' : ((await input.continueInWorktree?.('change the readme', { project: 'transkribe' })) ?? 'no tool')));
    const courier = f.courier();
    const project = () => f.state().projects.find((p) => p.name === 'transkribe')!;
    const starts = (cwd: string): void => {
      expect(git(cwd, 'log', '-1', '--format=%s').trim()).toBe('not pushed');
      expect(git(cwd, 'status', '--porcelain').trim()).toBe('M README.md');
      expect(readFileSync(path.join(cwd, 'README.md'), 'utf8')).toBe('# changed\n');
      expect(existsSync(path.join(cwd, '.env'))).toBe(false);
    };
    // Through a chat, whose agent asks for the worktree.
    const bring = await saidWith(courier, ASK, mine);
    const chat = await f.newChat(ASK, bring);
    courier.follow('lucebox', [bring[0]!.offer!.id]);
    await waitFor(() => f.runs.length === 2, 30_000);
    const made = project().workspaces.find((w) => w.chat === chat.id)!;
    starts(made.path);
    expect(made.base).toBe(project().base);
    // A new worktree, which is there before its message's project is.
    const again = await saidWith(courier, ASK, mine);
    await f.newWorktree(ASK, again, 'transkribe');
    courier.follow('lucebox', [again[0]!.offer!.id]);
    await waitFor(() => f.runs.length === 3, 30_000);
    starts(f.runs[2]!.place!.cwd);
    // What every member's work starts from didn't change, and neither says otherwise.
    expect(git(there, 'rev-parse', 'HEAD')).toBe(main);
    expect(git(there, 'status', '--porcelain')).toBe('');
    expect(git(there, 'for-each-ref', 'refs/beluga')).toBe('');
    expect(f.lines().filter((l) => l.includes('1 commit not pushed and 1 changed file not committed'))).toHaveLength(2);
  });

  it('Stop while it’s on its way takes the message back, and the next one doesn’t wait for it', { timeout: 60_000 }, async () => {
    const f = await factory([]);
    const { sh } = hostReadyDeps();
    let slow!: () => void;
    const held = new Promise<void>((r) => (slow = r));
    // The clone never gets anywhere until the test ends it.
    Object.assign((readyingOf(f.session) as unknown as { deps: object }).deps, { sh: async (c: string, o?: object) => (c.includes(' clone ') ? (await held, { code: 1, out: 'stopped' }) : sh(c, o)) });
    const chat = await f.newChat(ASK, [{ name: 'transkribe', origin: 'https://github.com/acme/transkribe.git' }]);
    expect(f.session.host.stopRun(`ws:${chat.id}`).returned).toEqual([ASK]);
    f.submit(chat.id, 'never mind, say hi', []);
    await waitFor(() => f.runs.length === 1, 10_000);
    expect(f.runs[0]!.prompt).toContain('never mind');
    slow();
  });

  it('a member who may not write in the chat brings nothing: the call is refused before it runs', () => {
    const book = new AccessBook(path.join(base, 'access.json'));
    const ws = { id: 'chat-0a1b2c3d', askedBy: { kind: 'member', id: 'bo-peer-id-0123456789', name: 'Bo' } };
    const state = { projects: [{ id: 'chats', workspaces: [ws] }] } as never;
    book.set(state, 'bo-peer-id-0123456789', false, { kind: 'chat', id: ws.id }, 'claimed');
    const args = [ASK, { channel: `ws:${ws.id}`, bring: [{ name: 'transkribe', origin: 'https://github.com/acme/transkribe.git' }] }];
    expect(memberRefuses(state, book, { method: 'session.submit', args, peer: ADA, admin: false })).toBeDefined();
  });
});

describe('the project’s .env files, from the member’s computer', () => {
  const VALUE = 'made-up-value-42';
  /** Ada's app beside the factory: her projects, what she is asked, and her calls there as the door makes them. */
  function withApp(f: Awaited<ReturnType<typeof factory>>, mine: string, opts: { online?: () => boolean; waitMs?: number } = {}) {
    const book = new AccessBook(path.join(base, 'access.json'));
    attachMemberPolicy(f.session, { refuses: () => undefined, hidden: () => new Set(), admins: () => [], workOwner: (id) => workOwner(f.state(), book, id) });
    let asks: readonly EnvSendAsk[] = [];
    let ever = 0;
    const app = new EnvSend({
      file: path.join(base, 'env-send.json'),
      projects: () => [{ id: 'mine', name: 'transkribe', root: mine }],
      machineName: () => 'lucebox',
      shared: () => true,
      publish: (now) => ((ever += now.length > asks.length ? 1 : 0), (asks = now)),
      call: async (_m, method, args) => runAsAsker({ kind: 'member', id: ADA, name: 'Ada' }, () => (HANDLERS as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(f.session, ...args)),
    });
    const waits = new EnvWaits({
      name: () => 'lucebox',
      worktrees: () => f.state().projects.flatMap((p) => p.workspaces),
      ownerOf: (id) => workOwner(f.state(), book, id),
      apps: (peer) => (peer === ADA && (opts.online?.() ?? true) ? ['ada-app'] : []),
      ask: async (_app, id, wait) => (wait ? app.answered('lucebox', id) : app.offerNow('lucebox', id)),
      ...(opts.waitMs ? { waitMs: opts.waitMs } : {}),
    });
    f.session.host.attachFactoryQueue(new FactoryQueue({ name: 'lucebox', gateOf: (c) => waits.why(c) }));
    f.session.host.attachRunNotes((c) => waits.note(c));
    return { app, asks: () => asks, ever: () => ever };
  }
  /** Asks for the worktree on its first run, and says what .env it finds there on the next. */
  const works = async (input: AgentRunInput): Promise<string> => {
    if (!input.place?.cwd.includes('transkribe') || !input.place.autoEdit) return (await input.continueInWorktree?.('change the readme', { project: 'transkribe' })) ?? 'no tool';
    const file = path.join(input.place.cwd, '.env');
    return existsSync(file) ? `has ${readFileSync(file, 'utf8').trim()}` : 'has none';
  };
  const said1 = (f: Awaited<ReturnType<typeof factory>>, words: string): boolean => f.state().log.some((l) => l.type === 'agent' && l.text.includes(words));
  const mineWithEnv = (): string => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    writeFileSync(path.join(mine, '.env'), `API_KEY=${VALUE}\n`);
    return mine;
  };

  it('one yes, and the worktree its agent made has them before the agent starts; Always asks no more', { timeout: 60_000 }, async () => {
    const mine = mineWithEnv();
    const f = await factory([], works);
    const app = withApp(f, mine);
    await f.newChat(ASK, await said(ASK, mine));
    await waitFor(() => app.asks().length === 1, 30_000);
    expect(app.asks()[0]).toMatchObject({ files: ['.env'], shared: true });
    // The agent waits for the answer.
    expect(f.runs).toHaveLength(1);
    await app.app.decide(app.asks()[0]!.id, 'always');
    await waitFor(() => said1(f, `has API_KEY=${VALUE}`), 20_000);
    const project = f.state().projects.find((p) => p.name === 'transkribe')!;
    const worktree = project.workspaces.find((w) => w.kind === 'worktree')!;
    // Hers only: not in the project's folder every member's worktrees are made from, now or after a look at the env files.
    writeFileSync(path.join(project.root, '.env'), 'SHARED=1\n');
    await f.session.workspaces!.checkEnv(project.id);
    expect(readFileSync(path.join(project.root, '.env'), 'utf8')).toBe('SHARED=1\n');
    // Another member can't claim that worktree: it is part of her chat.
    const claims = new AccessBook(path.join(base, 'claims.json'));
    claims.find = (id) => f.state().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
    expect(() => claims.claim(f.state(), 'bo-peer-id-0123456789', false, { kind: 'worktree', id: worktree.id })).toThrow(/owns that/);
    expect(workOwner(f.state(), claims, worktree.id)).toBe(ADA);
    // And never in a commit, with no .gitignore to say so.
    expect(git(worktree.path, 'status', '--porcelain')).toBe('');
    // The next worktree, made from the app: no question.
    rmSync(path.join(project.root, '.env'));
    const again = 'in @transkribe one more';
    await f.newChat(again, await said(again, mine));
    await waitFor(() => f.runs.filter((r) => r.place?.cwd.includes('transkribe') && r.place.autoEdit).length === 2, 30_000);
    await waitFor(() => f.state().log.filter((l) => l.type === 'agent' && l.text.includes(`has API_KEY=${VALUE}`)).length === 2, 20_000);
    expect(app.ever()).toBe(1);
  });

  it('a project the factory can’t clone, sent from her computer, gets them too', { timeout: 60_000 }, async () => {
    const mine = mineWithEnv();
    git(mine, 'remote', 'set-url', 'origin', 'https://github.com/acme/no-such.git');
    const f = await factory([], works);
    const app = withApp(f, mine);
    const courier = f.courier();
    const bring = await saidWith(courier, ASK, mine);
    await f.newChat(ASK, bring);
    courier.follow('lucebox', bring.map((p) => p.offer!.id));
    await waitFor(() => app.asks().length === 1, 40_000);
    // It came with its history, and without the file.
    expect(existsSync(path.join(f.state().projects.find((p) => p.name === 'transkribe')!.root, '.env'))).toBe(false);
    await app.app.decide(app.asks()[0]!.id, 'once');
    await waitFor(() => said1(f, `has API_KEY=${VALUE}`), 20_000);
  });

  it('Don’t Send, no answer or a computer that is off: the work starts, and the agent hears which are missing', { timeout: 60_000 }, async () => {
    const mine = mineWithEnv();
    const f = await factory([], works);
    let online = true;
    const app = withApp(f, mine, { online: () => online, waitMs: 1_500 });
    const last = (): string => f.runs.at(-1)!.prompt;
    await f.newChat(ASK, await said(ASK, mine));
    await waitFor(() => app.asks().length === 1, 30_000);
    await app.app.decide(app.asks()[0]!.id, 'never');
    await waitFor(() => f.runs.length === 2, 20_000);
    expect(last()).toContain('Missing here: .env');
    await f.newChat(ASK, await said(ASK, mine));
    await waitFor(() => f.runs.length === 4, 20_000);
    expect(last()).toContain('Missing here: .env');
    online = false;
    await f.newChat(ASK, await said(ASK, mine));
    await waitFor(() => f.runs.length === 6, 20_000);
    expect(last()).toContain('isn’t connected');
    expect(f.runs.map((r) => r.prompt).join()).not.toContain(VALUE);
  });

  it('a member’s files go only into their own worktree, never the project’s folder, another member’s or over a file git keeps', { timeout: 60_000 }, async () => {
    const f = await factory([repo('ratel', path.join(base, 'there', 'ratel'))]);
    withApp(f, base);
    const project = f.state().projects.find((p) => p.name === 'ratel')!;
    const make = (peer: string, name: string) => runAsAsker({ kind: 'member', id: peer, name: peer }, () => f.session.workspaces!.newWorktree(project.id, name)) as Promise<{ id: string; path: string }>;
    const [mine, theirs] = [await make(ADA, 'mine'), await make('bo-peer-id-0123456789', 'theirs')];
    const file = (p: string) => ({ path: p, data: Buffer.from(`A=${VALUE}\n`).toString('base64') });
    const send = (ids: string[], ...files: string[]) => runAsAsker({ kind: 'member', id: ADA, name: 'Ada' }, async () => HANDLERS['machines.env.receive'](f.session, ids, files.map(file)));
    const main = project.workspaces.find((w) => w.kind === 'main')?.id ?? project.id;
    await expect(send([theirs.id], '.env')).rejects.toThrow(/your own/);
    await expect(send([mine.id, theirs.id], '.env')).rejects.toThrow(/your own/);
    await expect(send([main], '.env')).rejects.toThrow(/your own/);
    // The repository says it keeps this one: a sent copy would be committed.
    writeFileSync(path.join(mine.path, '.gitignore'), '!.env.kept\n');
    expect(await send([mine.id], '.env', '.env.kept', '.ssh/.env', 'id_rsa', '../.env')).toEqual({ written: ['.env'] });
    expect(existsSync(path.join(project.root, '.env')) || existsSync(path.join(theirs.path, '.env'))).toBe(false);
  });

  it('a variable an admin set for the project wins over the same name in a member’s file', async () => {
    const f = await factory([repo('ratel', path.join(base, 'there', 'ratel'))], async (input) => `${input.env?.API_KEY} ${input.env?.ONLY_MINE}`);
    const project = f.state().projects.find((p) => p.name === 'ratel')!;
    const runs = new FactoryRuns({ store: f.session.store, subscriptions: f.session.subscriptions, dir: base, name: () => 'lucebox', command: () => undefined, spawn: () => undefined as never, projectEnv: () => ({ API_KEY: 'admin' }) });
    f.session.host.attachOwnerEnv((c) => runs.runEnv(c));
    f.session.env.setClaudeDotenv(project.id, true);
    const ws = (await f.session.workspaces!.newWorktree(project.id, 'mine')) as { id: string; path: string };
    writeFileSync(path.join(ws.path, '.env'), 'API_KEY=member\nONLY_MINE=yes\n');
    f.submit(ws.id, 'go', []);
    await waitFor(() => said1(f, 'admin yes'), 10_000);
  });
});

describe('a message that @mentions a place', () => {
  it('its agent reads what the place is: from here, or as the sender’s computer sent it', { timeout: 30_000 }, async () => {
    const f = await factory([repo('ratel', path.join(base, 'there', 'ratel'))]);
    const box = { id: 'f'.repeat(16), kind: 'factory', name: 'lucebox', platform: 'linux', online: true, factoryId: 'f'.repeat(64) };
    attachMachines(f.session, { places: () => [{ id: 'here', kind: 'here', name: 'studio', platform: 'macos', online: true }, box], list: () => [] } as unknown as Machines);
    f.session.store.dispatch({ type: 'factories', factories: [{ id: box.factoryId, name: 'lucebox', you: { signIns: ['claude'] }, runners: [{ id: 'q', kind: 'local', endpoint: 'http://127.0.0.1:1', model: 'qwen3', label: 'Qwen' }] }] as never });
    const chat = await f.newChat('@lucebox run the tests', [], 'ratel');
    await waitFor(() => f.runs.length === 1, 10_000);
    const got = f.runs[0]!.prompt;
    expect(got).toContain('@lucebox run the tests');
    expect(got).toContain(`<place mention="@lucebox" name="lucebox" kind="factory" id="${box.id}" online="yes" local_models="qwen3" runs_with="the user’s own Claude"/>`);
    // The chat stays where it is, and its line is only what was written.
    expect(f.lines()).toContain('@lucebox run the tests');

    const laptop: PlaceMention = { tag: 'ThisMac', id: 'a'.repeat(16), name: 'kay"s <Mac>', kind: 'computer', online: true };
    HANDLERS['session.submit'](f.session, 'copy it to @ThisMac', { channel: `ws:${chat.id}`, places: [laptop] });
    await waitFor(() => f.runs.length === 2, 10_000);
    expect(f.runs[1]!.prompt).toContain('<place mention="@ThisMac" name="kay s Mac" kind="computer"');
    // Words an app posted don't say where you want something run.
    f.session.askFromApp('run it on @lucebox', `ws:${chat.id}`, 'app');
    await waitFor(() => f.runs.length === 3, 10_000);
    f.session.submit('thanks', { channel: `ws:${chat.id}` });
    await waitFor(() => f.runs.length === 4, 10_000);
    for (const r of f.runs.slice(2)) expect(r.prompt).not.toContain('<place ');
  });
});

describe('what the sender’s computer says', () => {
  it('only projects the words tag', () => {
    const names = ['transkribe', 'app', 'mia'];
    expect(projectsTagged('in @Transkribe: fix it, @app.', names)).toEqual(['transkribe', 'app']);
    expect(projectsTagged('transkribe, a@app, @app/src, @app.js, `@app`, @mia', names, ['mia'])).toEqual([]);
  });

  it('goes with the message to a factory, in order, with no password; never to another computer', async () => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    git(mine, 'remote', 'set-url', 'origin', 'https://x:SECRET@github.com/acme/transkribe.git');
    const offer = { id: '11111111-1111-4111-8111-111111111111', project: { id: '22222222-2222-4222-8222-222222222222', root: 'a'.repeat(40) }, tip: 'b'.repeat(40) };
    const followed: string[] = [];
    const sent = async (kind?: 'factory'): Promise<unknown[][]> => {
      const link = Object.assign(new EventEmitter(), { isOpen: true, out: [] as string[], send(t: string) { this.out.push(t); }, close() { this.isOpen = false; } });
      const screen = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send() {}, close() {} });
      const machines = { book: { get: () => ({ name: 'lucebox', ...(kind ? { kind } : {}) }) }, drives: () => true, openLink: async () => link } as unknown as Machines;
      const door = new MachineDoor(machines, { mentioned: (t) => mentionedProjects(t, { projects: () => [{ name: 'transkribe', root: mine }], friends: () => [], offer: async () => ({ offer }) }), offered: (id, ids) => followed.push(id, ...ids), offerEnv: async (_id, ws) => ({ state: 'asked', sent: [], missing: [ws] }), places: (t, on) => (t.includes('@ThisMac') ? [{ tag: 'ThisMac', id: 'here', name: on, kind: 'computer', online: true }] : []) });
      door.open('0123456789abcdef', screen as never, { t: 'hello', token: 't', caps: [] } as never);
      await waitFor(() => link.out.length === 1);
      link.emit('message', encodeFrame({ t: 'welcome', clientId: 'x', version: '1', ipc: 1, snapshot: {} as never, seq: 0, clients: 1 }));
      const say = (id: string, method: string, args: unknown[]): void => void screen.emit('message', Buffer.from(encodeFrame({ t: 'call', id, method, args } as never)), false);
      say('1', 'workspaces.startChat', ['chats', ASK]);
      say('2', 'session.submit', ['then this', { channel: 'ws:a' }]);
      say('3', 'session.submit', ['on @ThisMac', { channel: 'ws:a' }]);
      const calls = (): unknown[][] => link.out.map((t) => parseClientFrame(t)).flatMap((x) => (x?.t === 'call' ? [[...x.args]] : []));
      await waitFor(() => calls().length === 3);
      // Its .env files: this daemon says it answers for them, and does, to a factory alone; the screen never hears it.
      link.emit('message', encodeFrame({ t: 'cap_call', id: 'c1', cap: 'offerEnv', args: ['wt-1', false] }));
      const frames = () => link.out.map((t) => parseClientFrame(t));
      await waitFor(() => frames().some((x) => x?.t === 'cap_result'));
      expect(frames().find((x) => x?.t === 'cap_result')).toMatchObject(kind ? { ok: true, value: { state: 'asked', missing: ['wt-1'] } } : { ok: false });
      expect(JSON.parse(link.out[0]!)).toMatchObject({ t: 'hello', caps: kind ? ['offerEnv'] : [] });
      door.closeAll('done');
      return calls();
    };
    // A place goes with the words to any computer, as it's known here.
    const place = ['on @ThisMac', { channel: 'ws:a', places: [{ tag: 'ThisMac', id: 'here', name: '0123456789abcdef', kind: 'computer', online: true }] }];
    expect(await sent('factory')).toEqual([['chats', ASK, null, { bring: [{ name: 'transkribe', origin: 'https://github.com/acme/transkribe.git', offer }] }], ['then this', { channel: 'ws:a' }], place]);
    // Only now, and only that factory, is asked whether it needs it.
    expect(followed).toEqual(['0123456789abcdef', offer.id]);
    expect(await sent()).toEqual([['chats', ASK], ['then this', { channel: 'ws:a' }], place]);
    expect(followed).toHaveLength(2);
  });
});
