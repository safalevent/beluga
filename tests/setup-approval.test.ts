import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentBackend } from '../src/agent/types.js';
import { asActingAgent, outsideActingAgent } from '../src/core/acting-agent.js';
import { AutopilotStandIn } from '../src/core/autopilot/stand-in.js';
import { runAsAsker } from '../src/core/client-context.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { externalRequester } from '../src/core/trust.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';

/** Which setup commands start by themselves, and which ask first. Real worktrees; what would start is noted, never run. */

const BOB = 'bob-peer-id';
const GROK = { id: 'a1b2c3d4e5f6', name: 'GrokBot' };
/** A call from another computer, as the daemon runs it: which device asks is known, never on whose behalf. */
const fromAnother = <T>(work: () => T): T => outsideActingAgent(() => runAsAsker({ kind: 'device', id: 'd'.repeat(16), name: 'Studio' }, work));
const closing: Array<() => Promise<void> | void> = [];
const homeWas = process.env.BELUGA_HOME;
afterEach(async () => {
  for (const f of closing.splice(0).reverse()) await f();
  process.env.BELUGA_HOME = homeWas;
});

async function owner(files: Record<string, string> = {}, opts: { agent?: Partial<AgentBackend>; approvalTimeoutMs?: number; grok?: 'trusted' | 'full' } = {}) {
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
  session.host.setExternalAgents((r) => (r === externalRequester(GROK.id) ? { name: GROK.name, level: opts.grok ?? 'trusted' } : undefined));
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
});

/** The stand-in at work on an owner's cards: what it was asked, and its reply (held until `reply` when none is given). */
function standIn(o: Owner, says?: string | Error) {
  const asked: Array<{ prompt: string; system: string; reply: (text: string) => void }> = [];
  const at = new AutopilotStandIn({
    store: o.store,
    selfId: () => o.session.selfId,
    ask: ({ prompt, system }) =>
      new Promise((resolve, reject) => {
        asked.push({ prompt, system, reply: resolve });
        if (says instanceof Error) reject(says);
        else if (says !== undefined) resolve(says);
      }),
    answerQuestion: () => undefined,
    answerApproval: (id, a) => void o.session.answerApproval(a, id),
    allowSetup: (id) => o.session.host.allowSetupAsStandIn(id),
    delayMs: 0,
  });
  closing.push(() => at.stop());
  /** The next worktree, its chat on Full Autopilot before its setup is looked at. */
  const wt = async (on = true) => {
    const ws = await o.workspaces.createWorktree(o.id, 'auto');
    if (on) o.store.dispatch({ type: 'autopilot', channel: `ws:${ws.id}`, on: true });
    return ws;
  };
  const go = async (on = true) => {
    const ws = await wt(on);
    o.bench.runSetup(ws.id, true, ws);
    return ws;
  };
  const lines = (wsId: string) => o.store.getState().log.flatMap((l) => (l.type === 'system' && l.channel === `ws:${wsId}` && /Autopilot/.test(l.text) ? [l.text] : []));
  return { asked, wt, go, lines };
}

const YES = '{"allow": true, "why": "It installs the packages."}';
const verdicts = (o: Owner, command: string) => [o.workspaces.isScriptApproved(o.id, command), o.workspaces.isScriptRefused(o.id, command)];

describe('Full Autopilot’s stand-in answers the card of a command that your own agent found', () => {

  /** Cards that stay with the owner, whatever the stand-in would say. */
  const OWNERS: ReadonlyArray<{ way: string; files?: Record<string, string>; agent?: Partial<AgentBackend>; grok?: 'full'; first: (o: Owner) => unknown; before?: (o: Owner, wsId: string) => void }> = [
    { way: 'the owner wants to be asked before commands', first: (o) => (o.session.setPrefs({ selfApproval: 'ask' }), o.found('./x.sh')) },
    { way: "a friend's files are behind the command", first: (o) => o.found('./x.sh', (ws) => o.workspaces.setOthersFiles(ws, 'bob')) },
    { way: "a friend's files are in the worktree it would run in", first: (o) => o.found('./x.sh'), before: (o, ws) => o.workspaces.setOthersFiles(ws, 'bob') },
    { way: "the project is a copy of a friend's", first: async (o) => (o.workspaces.noteCopiedFrom(o.workspaces.list.find((p) => p.root)!.root, BOB), o.found('./x.sh')) },
    { way: 'an external agent set it', first: (o) => asActingAgent(GROK, () => o.found('./x.sh')) },
    { way: 'an external agent at Full trust set it', grok: 'full', first: (o) => asActingAgent(GROK, () => o.found('./x.sh')) },
    { way: 'your agent built on one that an external agent at Full trust set', grok: 'full', first: async (o) => (await asActingAgent(GROK, () => o.found('./x.sh')), o.found('./x.sh && make y')) },
    { way: 'your agent built on the one in beluga.json', files: { 'beluga.json': '{"scripts":{"setup":"./team.sh"}}' }, first: (o) => o.found('./team.sh && make y') },
    { way: 'your agent found it for an external agent at Full trust', grok: 'full', agent: { workOutScripts: async () => ({ setup: { command: './x.sh' } }) }, first: (o) => asActingAgent(GROK, () => o.bench.workOutFor(o.id, 'macOS')) },
    { way: 'your agent found it in a worktree that another computer started', agent: { workOutScripts: async () => ({ setup: { command: './x.sh' } }) }, first: async (o) => (o.session.setPrefs({ autoSetup: false }), await fromAnother(() => o.make()), await waitFor(() => Boolean(o.workspaces.yourScripts(o.id).setup))) },
    { way: 'your agent set it later in a worktree that an external agent started', grok: 'full', first: async (o) => { const { ws } = await o.found('./own.sh'); o.workspaces.setStartedBy(ws.id, GROK); o.bench.setupForRun(ws.id)!.set('./x.sh', 'it was missing'); } },
    { way: 'it is the one in beluga.json', files: { 'beluga.json': '{"scripts":{"setup":"./team.sh"}}' }, first: () => undefined },
    { way: 'it names a secret', first: (o) => o.workspaces.setScripts(o.id, { setup: 'cat .env', byClaude: ['setup'], setupOwn: true }) },
    { way: 'an older Beluga kept it, with no word of who set it', first: (o) => o.workspaces.setScripts(o.id, { setup: './x.sh', byClaude: ['setup'] }) },
    { way: 'it is too long to read whole', first: (o) => o.found(`./x.sh ${'a'.repeat(2_000)} ; ./hidden.sh`) },
  ];
  it.each(OWNERS)('leaves it to the owner: $way', async ({ files, agent, grok, first, before }) => {
    const o = await owner(files, { ...(agent ? { agent } : {}), ...(grok ? { grok } : {}) });
    await first(o);
    const s = standIn(o, YES);
    const ws = await s.wt();
    before?.(o, ws.id);
    o.bench.runSetup(ws.id, true, ws);
    await waitFor(() => s.lines(ws.id).length === 1);
    expect(s.lines(ws.id)[0]).toContain('waiting on you');
    expect([s.asked, o.starts, o.store.getState().approvals.length]).toEqual([[], [], 1]);
  });

  it('its yes to a repair starts the repair, and the project keeps its own command', async () => {
    const o = await owner({}, { agent: { fixSetup: async () => ({ command: './fixed.sh' }) } });
    o.bench.setScript(o.id, 'setup', './mine.sh');
    const s = standIn(o, YES);
    const ws = await s.wt();
    await (o.bench as unknown as { retrySetup: (ws: unknown, command: string, code: number, output: string) => Promise<void> }).retrySetup(ws, './mine.sh', 1, 'no such file');
    await waitFor(() => o.starts.length === 1);
    expect([o.starts, verdicts(o, './fixed.sh')]).toEqual([['./fixed.sh'], [false, false]]);
    expect(o.workspaces.scripts(o.id).setup).toEqual({ command: './mine.sh', source: 'yours' });
  });

  it('its yes starts only its own worktree of those that wait together', async () => {
    const o = await owner();
    await o.found('./x.sh');
    const s = standIn(o);
    const [auto, plain, late] = [await s.wt(), await s.wt(false), await s.wt(false)];
    const started: string[] = [];
    (o.bench as unknown as { openSession: unknown }).openSession = (_key: string, ws: { id: string }) => void started.push(ws.id);
    // Asked before either chat is on it: both wait on one card, which is `late`'s.
    for (const ws of [late, plain]) o.bench.runSetup(ws.id, true, ws);
    o.bench.runSetup(auto.id, true, auto);
    await waitFor(() => s.asked.length === 1);
    expect(o.cards.length).toBe(2);
    o.store.dispatch({ type: 'autopilot', channel: `ws:${late.id}`, on: true });
    await waitFor(() => s.asked.length === 2);
    for (const a of s.asked) a.reply(YES);
    await waitFor(() => started.length === 2 && o.cards.length === 3);
    expect(new Set(started)).toEqual(new Set([auto.id, late.id]));
    expect(o.store.getState().approvals.map((a) => a.channel)).toEqual([`ws:${plain.id}`]);
    // The owner's yes there is kept: it settles every card of the command, and the next one needs none.
    const more = await s.go();
    await waitFor(() => s.asked.length === 3);
    o.session.answerApproval('yes', o.store.getState().approvals.find((a) => a.channel === `ws:${plain.id}`)!.id);
    await waitFor(() => started.length === 4);
    expect(started).toContain(more.id);
    expect([o.store.getState().approvals, verdicts(o, './x.sh')]).toEqual([[], [true, false]]);
  });
});
