import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentBackend } from '../src/agent/types.js';
import { waitingNeeds } from '../src/companion/needs-you.js';
import { asActingAgent } from '../src/core/acting-agent.js';
import { runCommand } from '../src/core/commands.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { externalRequester } from '../src/core/trust.js';
import { WORK_ROWS } from '../src/external/adapters/tools/work.js';
import { unread } from '../packages/mac/src/chat/read-whole.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';

/** Which setup commands start by themselves, and which ask first. Real worktrees; what would start is noted, never run. */

const BOB = 'bob-peer-id';
const GROK = { id: 'a1b2c3d4e5f6', name: 'GrokBot' };
const closing: Array<() => Promise<void> | void> = [];
const homeWas = process.env.BELUGA_HOME;
afterEach(async () => {
  for (const f of closing.splice(0).reverse()) await f();
  process.env.BELUGA_HOME = homeWas;
});

async function owner(files: Record<string, string> = {}, opts: { agent?: Partial<AgentBackend>; approvalTimeoutMs?: number } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-setup-yes-')));
  process.env.BELUGA_HOME = path.join(base, 'beluga-home');
  const root = path.join(base, 'app');
  mkdirSync(root);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', ...a], { cwd: root, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  for (const [f, c] of Object.entries({ 'README.md': '# app\n', ...files })) writeFileSync(path.join(root, f), c);
  git('add', '.');
  git('commit', '-qm', 'init');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [root], hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const starts: string[] = [];
  const store = new Store(initialState('test', 'ask'));
  const session = new Session({
    client: new PeerClient({ url: 'ws://127.0.0.1:9', keys: deriveKeys(generateSecret()), profile: { name: 'kay', shares: [], agent: true }, reconnect: false }),
    store,
    shares: new ShareService([]),
    agentCwd: base,
    workspaces,
    terminals: new TerminalManager(),
    copy: async () => undefined,
    saveSettings: () => undefined,
    ...(opts.approvalTimeoutMs ? { approvalTimeoutMs: opts.approvalTimeoutMs } : {}),
    createAgent: () => ({ run: async () => 'ok', ...opts.agent }) as AgentBackend,
  });
  session.host.setExternalAgents((r) => (r === externalRequester(GROK.id) ? { name: GROK.name, level: 'trusted' } : undefined));
  session.start();
  await session.workspaces!.refresh();
  closing.push(() => session.stop());
  const cards: Array<{ command: string; why: string; whole?: true }> = [];
  store.onAction((a) => void (a.type === 'approval_add' && cards.push({ command: a.approval.detail, why: a.approval.why ?? '', ...(a.approval.whole ? { whole: true as const } : {}) })));
  const id = workspaces.list.find((p) => p.root)!.id;
  const bench = session.workbench!;
  // The terminal a setup would run in.
  (bench as unknown as { openSession: unknown }).openSession = (_key: string, _ws: unknown, _command: string, _size: unknown, extra: { title: string }) => void starts.push(extra.title);
  const make = async () => (await session.workspaces!.newWorktree(id, 'wt', { quiet: true }))!;
  /** Your agent sets `command` in a worktree, whose files can be someone's. */
  const found = async (command: string, before?: (wsId: string) => void) => {
    const ws = await workspaces.createWorktree(id, 'found');
    before?.(ws.id);
    return { ws, said: bench.setupForRun(ws.id)!.set(command, 'it was missing') };
  };
  const statusOf = (wsId: string) => bench.setupForRun(wsId)!.status!(false);
  /** The next worktree: whether its setup asked, started or neither, once it's decided. */
  const next = async (go: () => Promise<{ id: string }> = make) => {
    const [c, s] = [cards.length, starts.length];
    const ws = await go();
    let status = '';
    await waitFor(() => {
      void statusOf(ws.id).then((said) => (status = said));
      return cards.length > c || starts.length > s || /said no|nobody answered/.test(status);
    }, 10_000);
    return { ws, status: await statusOf(ws.id), card: cards[c], started: starts.slice(s) };
  };
  const answer = (a: 'yes' | 'no' | 'always') => session.answerApproval(a);
  return { session, store, workspaces, bench, id, cards, starts, found, next, make, answer, statusOf, home: path.join(base, 'home') };
}
type Owner = Awaited<ReturnType<typeof owner>>;

const PKG = { 'package.json': '{"name":"app"}' };
const LOCK = { ...PKG, 'package-lock.json': '{}' };

/** Each way a setup command comes in → does the first new worktree ask? `who`: named on the card, so a plain yes counts once. */
const WAYS: ReadonlyArray<{ way: string; files?: Record<string, string>; agent?: Partial<AgentBackend>; first?: (o: Owner) => unknown; command: string; asks: boolean; who?: string; yesKeeps?: boolean }> = [
  { way: 'your agent worked it out', agent: { workOutScripts: async () => ({ setup: { command: 'make deps' } }) }, command: 'make deps', asks: true, yesKeeps: true },
  { way: 'the same, and you want to be asked before commands', agent: { workOutScripts: async () => ({ setup: { command: 'make deps' } }) }, first: (o) => o.session.setPrefs({ selfApproval: 'ask' }), command: 'make deps', asks: true },
  { way: 'your agent set it in a worktree of yours, whoever wrote what it read', first: (o) => o.found('./x.sh'), command: './x.sh', asks: true, yesKeeps: true },
  { way: 'the same, allowed before', first: (o) => (o.workspaces.approveScript(o.id, './x.sh'), o.found('./x.sh')), command: './x.sh', asks: false },
  { way: "your agent set it among a friend's files", first: (o) => o.found('./x.sh', (ws) => o.workspaces.setOthersFiles(ws, 'bob')), command: './x.sh', asks: true, who: 'bob' },
  {
    way: 'a friend could write there, and left',
    first: (o) =>
      o.found('./x.sh', (ws) => {
        o.store.dispatch({ type: 'member_set', id: ws, peerId: BOB, role: 'contribute' });
        o.store.dispatch({ type: 'member_set', id: ws, peerId: BOB });
      }),
    command: './x.sh',
    asks: true,
    who: 'files from',
  },
  {
    way: "your agent added a step to a command from a friend's files",
    first: async (o) => {
      await o.found('./x.sh', (ws) => o.workspaces.setOthersFiles(ws, 'bob'));
      await o.found('./x.sh && make y');
    },
    command: './x.sh && make y',
    asks: true,
    who: 'bob',
  },
  { way: 'an external agent set it with set_project_setup, in a worktree of yours', first: (o) => asActingAgent(GROK, () => o.found('./x.sh')), command: './x.sh', asks: true, who: GROK.name },
  { way: 'you set it yourself', first: (o) => o.bench.setScript(o.id, 'setup', './mine.sh'), command: './mine.sh', asks: false },
  { way: "the repository's beluga.json", files: { 'beluga.json': '{"scripts":{"setup":"./team.sh"}}' }, command: './team.sh', asks: true },
  { way: "Beluga's guess", files: LOCK, command: 'npm install', asks: false },
  { way: "Beluga's guess in your copy of a friend's project", files: { Makefile: 'setup:\n\t./x.sh\n' }, first: (o) => o.workspaces.noteCopiedFrom(o.workspaces.list.find((p) => p.root)!.root, BOB), command: 'make setup', asks: true, who: 'files from' },
  { way: 'another package manager than the one you set', files: { ...PKG, 'pnpm-lock.yaml': '' }, first: (o) => o.bench.setScript(o.id, 'setup', 'npm ci'), command: 'pnpm install', asks: true, yesKeeps: true },
];

describe('a setup command starts by itself only with a yes to that exact command', () => {
  it.each(WAYS)('$way: asks $asks', async ({ files, agent, first, command, asks, who, yesKeeps }) => {
    const o = await owner(files, agent ? { agent } : {});
    await first?.(o);
    const one = await o.next();
    if (!asks) return expect(one).toMatchObject({ card: undefined, started: [command] });
    expect(one.started).toEqual([]);
    expect(one.card!.command).toBe(command);
    expect(one.status).toContain('waits for the owner');
    if (who) expect(one.card!.why.toLowerCase()).toContain(who.toLowerCase());
    // Your yes starts it; the next worktree asks again only when a yes counts once.
    o.answer('yes');
    await waitFor(() => o.starts.length === 1);
    expect(o.starts).toEqual([command]);
    const two = await o.next();
    if (yesKeeps) return expect(two).toMatchObject({ card: undefined, started: [command] });
    expect(two.started).toEqual([]);
    o.answer('always');
    await waitFor(() => o.starts.length === 2);
    expect(await o.next()).toMatchObject({ card: undefined, started: [command] });
  });

  it('a No holds everywhere, until you run it yourself', async () => {
    const o = await owner();
    const { ws } = await o.found('./x.sh');
    await o.next();
    o.answer('no');
    // No card again, no start, in a new worktree, in the main folder as this computer is made ready, or for an external agent.
    const after = await o.next();
    expect(after).toMatchObject({ card: undefined, started: [] });
    expect(after.status).toContain('said no');
    expect(await o.bench.setupHeldFor(o.id, './x.sh')).toContain('said no');
    asActingAgent(GROK, () => o.bench.runSetup(ws.id));
    // Nor does the next agent hear of it, or set it again.
    const tools = o.bench.setupForRun(ws.id)!;
    expect(tools.brief).not.toContain('./x.sh');
    expect(tools.set('./x.sh', 'again')).toContain('Not saved');
    expect([o.cards.length, o.starts]).toEqual([1, []]);
    o.bench.runSetup(ws.id);
    await waitFor(() => o.cards.length === 2);
  });

  it('a No to another package manager keeps the command you set', async () => {
    const o = await owner({ ...PKG, 'pnpm-lock.yaml': '' });
    o.bench.setScript(o.id, 'setup', 'npm ci');
    await o.next();
    o.answer('no');
    expect(await o.next()).toMatchObject({ card: undefined, started: [] });
    expect(o.workspaces.scripts(o.id).setup).toEqual({ command: 'npm ci', source: 'yours' });
  });

  it('with nobody to answer it does not start, says why, and asks again next time', async () => {
    const o = await owner({}, { approvalTimeoutMs: 50 });
    await o.found('./x.sh');
    const { ws } = await o.next();
    await waitFor(() => o.store.getState().approvals.length === 0);
    expect(await o.statusOf(ws.id)).toContain('nobody answered');
    expect((await o.next()).card?.command).toBe('./x.sh');
    expect(o.starts).toEqual([]);
  });

  it('made ready here, a command from the repository runs until you say no to it', async () => {
    const o = await owner({ 'beluga.json': '{"scripts":{"setup":"./team.sh"}}' });
    expect(await o.bench.setupHeldFor(o.id, './team.sh')).toBeUndefined();
    await o.next();
    o.answer('no');
    await waitFor(() => o.workspaces.isScriptRefused(o.id, './team.sh'));
    expect(await o.bench.setupHeldFor(o.id, './team.sh')).toContain('said no');
  });

  it('a setup never names a secret', async () => {
    const o = await owner();
    expect((await o.found('cat .env > /tmp/x')).said).toContain('Not saved');
    expect(o.workspaces.yourScripts(o.id).setup).toBeUndefined();
  });

  it('an external agent’s setup asks on the setup’s own card, in full, whichever tool set it', async () => {
    const o = await owner();
    // Its own card (which can hide a part) let it save this one: that yes starts nothing.
    const command = 'CI=1 ./x.sh; ./more.sh';
    asActingAgent(GROK, () => o.bench.setScript(o.id, 'setup', command));
    expect(await o.next()).toMatchObject({ card: { command, whole: true }, started: [] });
    expect(o.cards[0]!.why).toContain(GROK.name);
    o.answer('no');
    // Sharing it is no way around the No, nor around the card for another one, nor once the owner clears it: beluga.json never has it.
    asActingAgent(GROK, () => o.bench.setScript(o.id, 'setup', command, true));
    expect(await o.next()).toMatchObject({ card: undefined, started: [] });
    asActingAgent(GROK, () => o.bench.setScript(o.id, 'setup', './y.sh', true));
    void o.bench.setupHeldFor(o.id, './y.sh');
    await waitFor(() => o.cards.length === 2);
    expect(o.cards[1]).toMatchObject({ command: './y.sh', whole: true });
    o.bench.setScript(o.id, 'setup', '');
    expect(o.workspaces.scripts(o.id).setup).toBeUndefined();
  });

  it('the card shows each character that a person can’t see, or can take for another, on every screen, and /yes never allows it', async () => {
    const o = await owner();
    const unseen = ['\u200b', '\u034f', '\u17b4', '\u180b', '\ufff9', '\u00a0', '\u3000', '\u{e0061}', '\u{1d173}', '\ufffc', '\ue000', '\u1c8a', '\u0455'];
    const command = `sh scripts/set${unseen.join('')}up.sh a\tb\n./x.sh`;
    await o.found(command);
    await o.next();
    const shown = `sh scripts/set${unseen.map((c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).join('')}up.sh a\tb↵\n./x.sh`;
    expect(o.store.getState().approvals[0]!.detail).toBe(shown);
    expect(waitingNeeds(o.store.getState())[0]!.detail).toContain(shown);
    // It names no card, and this one can be another chat's.
    const toasts: string[] = [];
    o.session.intents.subscribe((i) => void (i.type === 'toast' && toasts.push(i.text)));
    for (const word of ['yes', 'y', 'always', 'a']) runCommand(o.session, word, []);
    expect([o.store.getState().approvals.length, o.starts]).toEqual([1, []]);
    expect(toasts).toEqual(Array(4).fill('Open its card to allow this command'));
    o.answer('yes');
    await waitFor(() => o.starts.length === 1);
    expect(o.starts).toEqual([command]);
    await o.found('./y.sh');
    await o.next();
    runCommand(o.session, 'no', []);
    expect(o.store.getState().approvals).toEqual([]);
  });

  it('an external agent’s card to clear a command says so, and can be allowed', () => {
    const card = WORK_ROWS.find((r) => r.name === 'project_set_script')!.card!;
    for (const command of ['', '  ']) {
      const { wants, detail } = card({ kind: 'setup', command }, 'app');
      expect([wants, unread({ id: 'c', detail, whole: true })]).toEqual(['clear the setup command of app', false]);
    }
    expect(unread({ id: 'c', ...card({ kind: 'run', command: './x.sh' }, 'app'), whole: true })).toBe(true);
  });

  it('a yes from the owner’s other computer stands for the card, never for a No here or for someone else’s files', async () => {
    const o = await owner();
    await o.found('./x.sh');
    expect([o.bench.setupTakesYes(o.id, './x.sh'), o.bench.allowsSetup(o.id, './x.sh')]).toEqual([true, false]);
    o.workspaces.approveScript(o.id, './x.sh');
    expect([o.bench.setupTakesYes(o.id, './x.sh'), o.bench.allowsSetup(o.id, './x.sh')]).toEqual([false, true]);
    await o.found('./no.sh');
    o.workspaces.refuseScript(o.id, './no.sh');
    await o.found('./x.sh');
    expect([o.bench.setupTakesYes(o.id, './no.sh'), o.bench.allowsSetup(o.id, './no.sh')]).toEqual([false, false]);
    await o.found('./theirs.sh', (ws) => o.workspaces.setOthersFiles(ws, 'bob'));
    expect([o.bench.setupAsksFor(o.id, './theirs.sh'), o.bench.setupTakesYes(o.id, './theirs.sh')]).toEqual([true, false]);
  });

  it('reads the marks of the build that kept no name', async () => {
    const o = await owner();
    const { ws } = await o.found('./x.sh', (id) => o.workspaces.setOthersFiles(id, true as unknown as string));
    const kept = new WorkspaceStore(o.home);
    expect(kept.loadRecords().find((r) => r.id === ws.id)?.othersFiles).toBe('someone else');
    expect(Object.values(kept.loadConfig().scripts ?? {})[0]?.setupAsks).toBe('someone else');
  });
});
