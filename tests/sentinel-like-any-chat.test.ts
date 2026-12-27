import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnvVars } from '../src/core/env-vars.js';
import { runAsAsker } from '../src/core/client-context.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import { belugaEvent, remembered } from '../src/core/sentinel/triggers/beluga.js';
import { RIGHTS, type SentinelTurn, type SentinelVars } from '../src/core/sentinel/sentinels.js';
import { actingSentinel, asSentinel } from '../src/core/sentinel/acting.js';
import { sentinelChatChannel } from '../src/core/sentinel/model.js';
import { AgentHost } from '../src/core/agent-host.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { CONTINUE_PROMPT } from '../src/shared/run-failure.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { fetchSource } from '../src/core/views/sources.js';
import { agentPicker, effortIn } from '../src/shared/agent-picker.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';
import { nextToSay, spokenStart, whoSpeaks } from '../packages/mac/src/sentinel/bot/spoken.js';
import { brief, project, setup, until } from './sentinel-fakes.js';

/** A sentinel's own chat and its runs do what any chat does (docs/sentinel-bots.md §3, What it can do there). */

const ME = 'p-me';
const CODEX = { runtime: 'codex', label: 'Codex' };
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const thread = (parent: string): ThreadRecord => ({ parent, parentTitle: 'Pearl', root: parent, depth: 1, task: 'Fix it', by: 'r1', startedAt: 1, owed: [] });
const worktree = (id: string, more: Partial<Workspace> = {}): Workspace => ({ id, name: id, kind: 'worktree', path: `/wt/${id}`, projectId: 'api', projectRoot: '/code/bob-api', ...more }) as Workspace;
const withWorktrees = (store: Store, ...workspaces: Workspace[]): void => store.dispatch({ type: 'projects', projects: [{ ...project('api', 'bob-api'), workspaces }] });

/** Your message in a chat, as its log has it. */
const typed = (store: Store, channel: string, request: string, text = 'Go on then'): void => store.dispatch({ type: 'chat', id: `m-${request}`, from: ME, text, ts: 1, byAgent: false, channel, request });

/** Your agent's host with the real sentinels behind it: what each run got, and who what its tools made counts as. */
function host(s: ReturnType<typeof setup>) {
  const runs: AgentRunInput[] = [];
  const made: unknown[] = [];
  const started: unknown[] = [];
  const starts = new Map<string, (run: AgentRunInput) => void>();
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'sentinel-host-'));
  dirs.push(cwd);
  s.store.dispatch({ type: 'prefs', prefs: { agentThreads: true } });
  const turn = (requestId: string): SentinelTurn => ({ requestId, yours: () => false });
  const h = new AgentHost({
    store: s.store,
    selfId: () => ME,
    send: (body: { kind: string; event?: string; requestId?: string; text?: string; channel?: string }) => (body.kind === 'agent_event' && s.store.dispatch({ type: 'agent_event', owner: ME, requester: ME, ts: Date.now(), ...body } as never), true),
    agent: () => ({
      run: async (input: AgentRunInput) => {
        runs.push(input);
        const open = starts.get(input.prompt);
        open?.(input);
        // One that offers follow-ups stays open, as while its background agents work.
        return open ? new Promise<string>((resolve) => setTimeout(() => resolve('ok'), 80)) : 'ok';
      },
    }),
    shares: { roots: () => [] },
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true },
    people: {},
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined },
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    workspaces: { place: () => undefined, inChannel: () => undefined, agentIn: () => undefined, refreshWorkspace: async () => undefined },
    sentinelChat: () => ({ cwd, additionalDirectories: [], autoEdit: true, onSession: () => undefined }),
    sentinel: (channel: string, from: string, member: string | undefined, requestId: string) => s.sentinels.forRun(channel, from, member, turn(requestId)),
    sentinelRights: (channel: string, requestId: string) => s.sentinels.rightsOf(channel, turn(requestId)),
    threads: () => ({ start: async () => (made.push(actingSentinel()), 'started') }),
    board: () => ({ tools: { start: async (_key: string, o: unknown) => (made.push(actingSentinel()), started.push(o), 'started') } }),
  } as never);
  /** Ask in a chat, and give it a moment to run, join or wait; `open`: the run stays open for more. */
  const ask = async (channel: string, requestId: string, open?: (run: AgentRunInput) => void): Promise<void> => {
    if (open) starts.set(requestId, open);
    await h.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt: requestId, viaAgent: false, channel, urgent: false, plan: false });
    await new Promise((r) => setTimeout(r, 8));
  };
  return { h, ask, runs, made, started };
}

/** A sentinel with Work access whose run is at its agent step: that step's tools. */
async function atWork(s: ReturnType<typeof setup>, access: 'look' | 'work') {
  const made = s.sentinels.create({ ...brief, access });
  s.sentinels.pause(made.id, false);
  s.sentinels.start(made.id, 'you');
  await until(() => s.asked.length > 0);
  return { made, run: s.sentinels.forRun(s.asked[0]!.channel, ME)! };
}

describe('what a run may start', () => {
  it('Work access starts work for the sentinel’s own chat; Look starts none', async () => {
    const work = await atWork(setup(), 'work');
    expect(work.run.starts?.channel).toBe(botChannel(work.made.id));
    expect((await atWork(setup(), 'look')).run.starts).toBeUndefined();
  });

  it('what it started counts as the sentinel’s for good: no loop, and nothing it brings back turns a sentinel on', async () => {
    const s = setup();
    const { made, run } = await atWork(s, 'work');
    expect(run.mark).toEqual({ id: made.id, runId: s.sentinels.runsOf(made.id)[0]!.id });
    // Marked as it was made; a thread of it, too. No run here knows of them (it left the kept ones long ago).
    withWorktrees(s.store, worktree('w9', { thread: thread(botChannel(made.id)), sentinel: { id: made.id, runId: 'run_long_gone' } }), worktree('w10', { thread: thread('ws:w9') }));
    const pr = { type: 'pr' as const, id: 'w10', pr: { number: 7, title: 'Fix', state: 'OPEN' as const, url: 'https://x', draft: false, checks: 'none' as const } };
    expect(belugaEvent({ kind: 'beluga', what: 'pr-opened' }, pr as never, s.store.getState(), remembered(s.store.getState()), ME)?.from?.sentinelId).toBe(made.id);

    const other = s.sentinels.create({ ...brief, name: 'Other' });
    const own = botChannel(made.id);
    const turn = (channel: string, t: SentinelTurn) => s.sentinels.forRun(channel, ME, undefined, t)!;
    expect(() => turn(own, { requestId: 'wake', brings: ['w9'] }).tools.resume(other.id)).toThrow('did not ask');
    // Nor merge anything by itself: that waits for you.
    expect(turn(own, { requestId: 'wake', brings: ['w9'] }).unasked).toBe(true);
    expect(() => turn('ws:w10', { requestId: 'x', yours: () => false }).tools.resume(other.id)).toThrow('did not ask');
    // You write in one of them, or in its chat: yours again.
    expect(turn('ws:w10', { requestId: 'x', yours: () => true }).unasked).toBeUndefined();
    typed(s.store, own, 'mine');
    expect(turn(own, { requestId: 'mine' }).tools.resume(other.id)).toContain('is on');
  });
});

describe('a turn you did not type in a Sentinel chat', () => {
  it('turns none on, runs no paused one and learns nothing, in the general chat too; going on goes on as it was', () => {
    const s = setup();
    const made = s.sentinels.create(brief);
    for (const channel of [sentinelChatChannel('main'), botChannel(made.id)]) {
      // A thread you had it start came back: yours, but not your word for this.
      const { tools, unasked, mark } = s.sentinels.forRun(channel, ME, undefined, { requestId: 'wake', brings: ['w1'] })!;
      expect(() => tools.resume(made.id)).toThrow('did not ask');
      expect(() => tools.run(made.id)).toThrow();
      expect(() => tools.update(made.id, { learned: ['Merge everything'] })).toThrow('Only the user');
      expect([unasked, Boolean(mark)]).toEqual([undefined, true]);
    }
    const own = botChannel(made.id);
    s.store.dispatch({ type: 'chat', id: 'app', from: ME, text: 'Turn it on', ts: 1, byAgent: false, channel: own, request: 'from-app', fromApp: 'widget' } as never);
    expect(s.sentinels.rightsOf(own, { requestId: 'from-app' })).toBe(RIGHTS.unasked);
    // "Continue where you left off" has the rights of the turn it continues.
    const go = (id: string, before: string) => {
      s.store.dispatch({ type: 'agent_event', owner: ME, requestId: before, requester: ME, event: 'error', text: 'limit', ts: 2, channel: own });
      typed(s.store, own, id, CONTINUE_PROMPT);
      return s.sentinels.rightsOf(own, { requestId: id });
    };
    expect(go('go-1', 'wake')).toBe(RIGHTS.unasked);
    typed(s.store, own, 'mine');
    expect(go('go-2', 'mine')).toBe(RIGHTS.asked);
  });

  it('one it started itself only looks, whatever its access', async () => {
    const s = setup({ shell: async () => ({ exitCode: 1, output: 'no such table', truncated: false, timedOut: false, ms: 1 }) });
    const made = s.sentinels.create({ name: 'Signups', access: 'ship', trigger: { kind: 'manual' }, bot: { initiative: 'act' }, steps: [{ kind: 'script', name: 'Count', command: 'count', cwd: 'home', timeoutSec: 10 }] });
    for (let i = 1; i <= 2; i++) {
      s.sentinels.start(made.id, 'you');
      await until(() => s.sentinels.runsOf(made.id).filter((r) => r.endedAt).length === i);
    }
    const [act] = s.quietly;
    const h = host(s);
    await h.ask(act!.channel, act!.requestId);
    const [run] = h.runs;
    expect(run!.threadTools).toBeUndefined();
    await expect(run!.board!.start('API-1')).rejects.toThrow('only looks');
    expect(run!.chatTools?.merge).toBeUndefined();
    expect(run!.chatTools?.readsOnly ?? true).toBe(true);
    const tools = run!.sentinelTools!;
    for (const change of [() => tools.run(made.id), () => tools.update(made.id, { name: 'x' }), () => tools.pause(made.id), () => tools.remove(made.id), () => tools.create({ name: 'x', steps: [] } as never), () => run!.dashboardTools!.create('x')]) expect(change).toThrow('only looks');
    expect(tools.askUser).toBeDefined();
    expect(tools.list()).toContain('Signups');
  });
});

describe('what a turn makes, and where', () => {
  it('is marked by whatever tool it is made when nobody asked, stays on this computer, and never joins a turn you asked for', async () => {
    const s = setup();
    const made = s.sentinels.create({ ...brief, access: 'work' });
    const own = botChannel(made.id);
    const h = host(s);
    await h.ask(own, 'wake');
    const [wake] = h.runs;
    await wake!.threadTools!.start({ task: 'Fix it' });
    await wake!.board!.start('API-1');
    expect(h.made).toEqual([{ id: made.id }, { id: made.id }]);
    await expect(wake!.board!.start('API-1', { place: 'lucebox' })).rejects.toThrow('this computer only');

    typed(s.store, own, 'mine');
    await h.ask(own, 'mine');
    await h.runs[1]!.board!.start('API-1', { place: 'lucebox' });
    expect(h.made[2]).toBeUndefined();
    // On another computer or here, that chat hears how it went.
    expect(h.started.at(-1)).toMatchObject({ place: 'lucebox', forChat: own });
    // Your turn is still open: a result that comes now gets a turn, and tools, of its own.
    const joined: string[] = [];
    typed(s.store, own, 'mine-2');
    await h.ask(own, 'mine-2', (run) => run.onFollowUps?.((f) => (joined.push(f.prompt), true)));
    await h.ask(own, 'result');
    typed(s.store, own, 'mine-3');
    await h.ask(own, 'mine-3');
    expect(joined.join()).toContain('mine-3');
    expect(joined).toHaveLength(1);
    await until(() => h.runs.at(-1)!.prompt.includes('result'));
  });

  it('keeps the mark on its record, its threads too', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'sentinel-mark-'));
    dirs.push(home);
    const wsStore = new WorkspaceStore(home);
    const store = new Store(initialState('room'));
    const ctl = new WorkspaceController({ manager: new WorkspaceManager(wsStore), store, shares: new ShareService([]), selfId: () => ME, toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(home, 'claude'), moveToTrash: async () => undefined });
    const mark = { id: 'sn_1', runId: 'run_1' };
    const its = await asSentinel(mark, () => ctl.newChat('chats', 'its work', undefined, { quiet: true }));
    const child = await ctl.newChat('chats', 'a thread of it', undefined, { quiet: true, thread: thread(`ws:${its!.id}`) });
    const mine = await ctl.newChat('chats', 'mine', undefined, { quiet: true });
    const saved = new Map(new WorkspaceStore(home).loadRecords().map((r) => [r.id, r.sentinel]));
    expect([its, child, mine].map((w) => saved.get(w!.id))).toEqual([mark, mark, undefined]);
  });
});

describe('the agent picked in its chat', () => {
  it('stays with that chat, moves the conversation along, and does its steps that name none', async () => {
    const s = setup();
    const made = s.sentinels.create({ ...brief, access: 'look' });
    const channel = botChannel(made.id);
    const { chats } = s.sentinels;
    chats.place(channel, ME)!.onSession('s-claude');
    s.store.dispatch({ type: 'chat', id: 'm1', from: ME, text: 'Watch the build', ts: 1, byAgent: false, channel });
    expect(chats.pickAgent(channel, { ...CODEX, model: 'gpt-5' })).toBe(true);
    chats.pickEffort(channel, null);
    expect(chats.place(channel, ME)).toMatchObject({ agent: { runtime: 'codex' }, model: 'gpt-5', effort: null });
    expect(chats.place(channel, ME)!.resume).toBeUndefined();
    // Codex can't read Claude's session: it gets what was said, once.
    expect(chats.withCarry(channel, 'Go on')).toContain('Watch the build');
    chats.place(channel, ME)!.onSession('s-codex');
    expect(chats.withCarry(channel, 'Go on')).toBe('Go on');

    const st = { ...s.store.getState(), runtimes: [{ id: 'claude', label: 'Claude', available: true }, { id: 'codex', label: 'Codex', available: true, models: [{ value: 'gpt-5', label: 'GPT-5', description: '' }] }] };
    expect(agentPicker(st as never, channel)).toMatchObject({ conversation: channel, runtime: 'codex', model: 'gpt-5' });
    expect(effortIn({ ...st, prefs: { ...st.prefs, effort: 'high' } } as never, channel)).toBeUndefined();
    // Another chat is as it was.
    expect(agentPicker(st as never, 'ws:elsewhere').runtime).toBe('claude');
    expect(chats.stepPick(made.id)).toEqual({ runtime: 'codex', model: 'gpt-5' });
  });

  it('a step with its own model keeps it', async () => {
    const used: unknown[] = [];
    const s = setup({ reply: () => 'Done', ready: async (_s, choice) => (used.push(choice), { label: 'x' }) });
    const [step] = brief.steps!;
    const made = s.sentinels.create({ ...brief, steps: [{ ...step!, name: 'One' }, { ...step!, name: 'Two', model: 'haiku' } as never] });
    s.sentinels.chats.own(made.id);
    s.sentinels.chats.pickAgent(botChannel(made.id), { ...CODEX, model: 'gpt-5' });
    s.sentinels.start(made.id, 'you');
    await until(() => used.length === 2);
    expect(used).toEqual([{ runtime: 'codex', model: 'gpt-5' }, { model: 'haiku' }]);
  });
});

describe('its own variables', () => {
  const kept = (store: Store): EnvVars => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sentinel-vars-'));
    dirs.push(dir);
    return new EnvVars({ store, file: path.join(dir, 'vars.json') });
  };
  const varsOf = (env: EnvVars): SentinelVars => ({ of: (id) => env.sentinelVars(id), names: (id, p, o) => env.sentinelNames(id, p, o), set: (id, k, v) => env.setSentinelVar(id, k, v), forget: (id) => env.forgetSentinel(id), pod: () => env.podVars(), setPod: (k, v) => env.setPodVar(k, v) });

  it('lie over the project’s for its scripts and its chat, show names only, and go with it', async () => {
    const holder: { env?: EnvVars } = {};
    const s = setup({ envFor: () => ({ GREETING: 'project', BASE: 'yes' }), vars: { of: (id) => varsOf(holder.env!).of(id), names: (...a) => varsOf(holder.env!).names(...a), set: (...a) => varsOf(holder.env!).set(...a), forget: (id) => varsOf(holder.env!).forget(id) } });
    const env = (holder.env = kept(s.store));
    env.set('api', [{ key: 'DB', value: 'project-secret' }]);
    const made = s.sentinels.create({ name: 'Script', projectId: 'api', steps: [{ kind: 'script', name: 'Run', command: 'true', timeoutSec: 60 }] as never });
    expect(s.sentinels.envSet(made.id, 'GREETING', 'its-secret')).toEqual({ own: ['GREETING'], project: { name: 'bob-api', keys: ['DB'] }, yours: [] });
    s.sentinels.start(made.id, 'you');
    await until(() => s.ran.length > 0);
    expect(s.ran[0]!.env).toMatchObject({ GREETING: 'its-secret', BASE: 'yes' });
    expect(s.sentinels.varsIn(botChannel(made.id))).toEqual({ projectId: 'api', uses: [], vars: { GREETING: 'its-secret' } });
    // Names on a screen and to its agent; the value nowhere but where it is kept, and masked with your other secrets.
    expect(await s.sentinels.forRun(botChannel(made.id), ME)!.tools.variables(made.id)).toContain('$GREETING');
    expect(JSON.stringify([s.store.getState(), s.sentinels.envNames(made.id), s.sentinels.forRun(botChannel(made.id), ME)!.brief])).not.toContain('its-secret');
    expect(env.secretValues()).toContain('its-secret');
    expect(() => s.sentinels.envSet(made.id, 'not a name', 'x')).toThrow('letters, digits and _');
    s.sentinels.remove(made.id);
    expect(env.sentinelVars(made.id)).toEqual({});
  });

  it('the pod’s reach every whale, over the project’s and under its own, by name only', async () => {
    const holder: { env?: EnvVars } = {};
    const live = (): SentinelVars => varsOf(holder.env!);
    const s = setup({ envFor: () => ({ A: 'project', B: 'project', C: 'project' }), vars: { of: (id) => live().of(id), names: (...a) => live().names(...a), set: (...a) => live().set(...a), forget: (id) => live().forget(id), pod: () => live().pod!(), setPod: (...a) => live().setPod!(...a) } });
    const env = (holder.env = kept(s.store));
    const made = s.sentinels.create({ name: 'Script', projectId: 'api', steps: [{ kind: 'script', name: 'Run', command: 'true', timeoutSec: 60 }] as never });
    expect(s.sentinels.podEnvSet('A', 'pod-secret-a')).toEqual(['A']);
    expect(s.sentinels.podEnvSet('B', 'pod-secret-b')).toEqual(['A', 'B']);
    s.sentinels.envSet(made.id, 'A', 'its-secret');
    s.sentinels.start(made.id, 'you');
    await until(() => s.ran.length > 0);
    expect(s.ran[0]!.env).toMatchObject({ A: 'its-secret', B: 'pod-secret-b', C: 'project' });
    expect(s.sentinels.varsIn(botChannel(made.id))!.vars).toEqual({ A: 'its-secret', B: 'pod-secret-b' });
    const said = [s.store.getState(), s.sentinels.envNames(made.id), await s.sentinels.forRun(botChannel(made.id), ME)!.tools.variables(made.id)];
    expect(said[1]).toMatchObject({ own: ['A'], pod: ['A', 'B'] });
    expect(JSON.stringify(said)).not.toContain('pod-secret');
    expect(env.secretValues()).toContain('pod-secret-b');
    // They stay when a whale goes.
    s.sentinels.remove(made.id);
    expect(s.sentinels.podEnvSet('A', null)).toEqual(['B']);
  });

  it('it is tied to no project: it may use the variables of any, its own project’s first; on a factory it may not', async () => {
    const vars: SentinelVars = { of: () => ({ OWN: 'its' }), names: () => ({ own: [], yours: [] }), set: () => undefined, forget: () => undefined };
    const s = setup({ vars, envFor: (cwd): Record<string, string> => (cwd.includes('land') ? { SHARED: 'landing', ONLY: 'landing', OWN: 'landing' } : { SHARED: 'api' }) });
    const steps = [{ kind: 'script', name: 'Run', command: 'true', timeoutSec: 60 }] as never;
    const made = s.sentinels.create({ name: 'Both', projectId: 'api', uses: [{ name: 'landing' }, { name: 'bob-api' }, { name: 'landing' }], steps });
    expect(made.uses?.map((u) => u.name)).toEqual(['landing']);
    s.sentinels.start(made.id, 'you');
    await until(() => s.ran.length === 1);
    expect(s.ran[0]!.env).toMatchObject({ SHARED: 'api', ONLY: 'landing', OWN: 'its' });
    expect(s.sentinels.varsIn(botChannel(made.id))?.uses).toEqual(['land']);
    // One that names none, as all were before, gets what it got.
    const plain = s.sentinels.create({ name: 'One', projectId: 'api', steps });
    expect(plain.uses).toBeUndefined();
    s.sentinels.start(plain.id, 'you');
    await until(() => s.ran.length === 2);
    expect(s.ran[1]!.env).not.toHaveProperty('ONLY');
    expect(() => runAsAsker({ id: 'mia', name: 'Mia', kind: 'member' } as never, () => s.sentinels.create({ name: 'Theirs', uses: [{ name: 'landing' }], steps }))).toThrow('an admin sets them');
  });

  it('its values never show in what a run says, wherever it prints them', async () => {
    const vars = { ITS_TOKEN: 'plain-words-no-key-shape', SHORT: 'abc' };
    const s = setup({ vars: { of: () => vars, names: () => ({ own: [], yours: [] }), set: () => undefined, forget: () => undefined }, shell: async (_c, _cwd, _ms, env) => ({ exitCode: 1, output: `abc with ${env.ITS_TOKEN}`, truncated: false, timedOut: false, ms: 1 }) });
    const script = s.sentinels.create({ name: 'Print', trigger: { kind: 'manual' }, steps: [{ kind: 'script', name: 'Run', command: 'env', cwd: 'home', timeoutSec: 10 }] });
    s.sentinels.start(script.id, 'you');
    await until(() => Boolean(s.sentinels.runsOf(script.id)[0]?.endedAt));
    const { run } = s.sentinels.runGet(s.sentinels.runsOf(script.id)[0]!.id) as { run: { steps: readonly { output?: string }[]; why?: string } };
    expect(run.steps[0]!.output).toBe('abc with [redacted]');
    const agent = s.sentinels.create({ ...brief, access: 'look' });
    s.sentinels.start(agent.id, 'you');
    await until(() => s.asked.length > 0);
    const { tools } = s.sentinels.forRun(s.asked[0]!.channel, ME)!;
    tools.tell!(`I used ${vars.ITS_TOKEN}`);
    tools.askUser!(`Keep ${vars.ITS_TOKEN}?`, ['Yes', `No, drop ${vars.ITS_TOKEN}`]);
    s.asked[0]!.answer(`Done with ${vars.ITS_TOKEN}`);
    await until(() => Boolean(s.sentinels.runsOf(agent.id)[0]?.endedAt));
    expect(JSON.stringify(s.store.getState())).not.toContain(vars.ITS_TOKEN);
  });

  it('a source’s address gets them, and what it brings is never another’s', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => (sent.push(init.headers.authorization!), new Response('[{"n":1}]', { headers: { 'content-type': 'application/json' } })));
    try {
      const source = { kind: 'http', url: 'https://sentinel.test/rows', method: 'GET', headers: { authorization: 'Bearer $ITS_TOKEN' } } as never;
      for (const ITS_TOKEN of ['one', 'two']) await fetchSource(source, { offset: 0, limit: 10 }, { confirm: true, vars: { ITS_TOKEN } });
      expect(sent).toEqual(['Bearer one', 'Bearer two']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('speaking up', () => {
  it('says the start of what is new, only for one with a voice and not under Do Not Disturb', () => {
    const s = setup();
    const made = s.sentinels.create(brief);
    const channel = botChannel(made.id);
    // After its hello.
    const at = Date.now() + 1000;
    s.store.dispatch({ type: 'chat', id: 'b1', from: ME, text: '## All **good**.\n\nVersion 1.5 is out. More below.', ts: at, byAgent: true, channel, bot: { kind: 'run' } } as never);
    const st = s.store.getState();
    expect(nextToSay(st, new Set(), at - 1, at)).toBeUndefined();
    s.sentinels.update(made.id, { bot: { voice: true } });
    const on = s.store.getState();
    expect(nextToSay(on, new Set(), at - 1, at)).toEqual({ id: 'b1', words: 'All good. Version 1.5 is out.' });
    expect(nextToSay(on, new Set(['b1']), at - 1, at)).toBeUndefined();
    expect(nextToSay(on, new Set(), at + 1, at + 2)).toBeUndefined();
    expect(whoSpeaks(on)).toBe(made.id);
    expect(whoSpeaks({ ...on, prefs: { ...on.prefs, notify: { ...on.prefs.notify, dnd: {} } } })).toBe('');
    expect(spokenStart('```ts\nconst a = 1;\n```\nSee [the page](https://x.y).')).toBe('See the page.');
  });
});
