import { describe, expect, it } from 'vitest';
import { createCodexRuntime } from '../src/agent/runtime/codex/index.js';
import { subscribedRuntime } from '../src/agent/runtime/subscribed.js';
import type { AgentRuntime } from '../src/agent/runtime/types.js';
import type { AgentBackend, AgentRunInput, FollowUp } from '../src/agent/types.js';
import { type AppState, Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { agentPicker } from '../src/shared/agent-picker.js';
import { modelMenu } from '../src/ui/settings-menus.js';
import { modelNameIn } from '../src/ui/menus.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { FakeCodex } from './fake-codex.js';
import { room } from './runtime-conformance.js';

const CODEX = { runtime: 'codex', label: 'Codex' };
const model = (id: string, displayName: string, efforts: string[], isDefault = false) => ({ id, model: id, displayName, description: '', hidden: false, isDefault, supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })) });
const SOL = model('gpt-6.2-sol', 'GPT-6.2-Sol', ['low', 'high', 'xhigh'], true);
const PAID = [SOL, model('gpt-6-sol', 'GPT-6-Sol', ['low', 'high']), model('gpt-6-luna', 'GPT-6-Luna', ['low', 'medium'])];
const FREE = [model('gpt-6-luna', 'GPT-6-Luna', ['low', 'medium'], true), model('gpt-5.6-luna', 'GPT-5.6-Luna', ['low'])];

/** Two ChatGPT accounts, a paid one (Main) and a free one, with one chat on Codex. */
async function accounts(opts: { readonly alone?: boolean; readonly model?: string } = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'me', isHost: true });
  let chat: Partial<Workspace> = { agent: CODEX, ...(opts.model ? { model: opts.model } : {}) };
  const change = (more: Partial<Workspace>): void => {
    chat = { ...chat, ...more };
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [{ id: 'a', name: 'a', path: '/p/a', kind: 'worktree', createdAt: 0, ...chat }] } as unknown as Project] });
  };
  change({});
  const paid = new FakeCodex();
  const free = Object.assign(new FakeCodex(), { threads: paid.threads });
  paid.models = PAID;
  free.models = FREE;
  const plain = createCodexRuntime({ connect: (o) => (o.env?.CODEX_HOME?.startsWith('/subs/') ? free : paid).connect(o) });
  const desk = new Subscriptions({
    store,
    setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }),
    record: () => chat,
    setRecord: (_id, subscription) => change({ subscription }),
    card: () => undefined,
    status: async (_runtime, env) => plain.status!(env),
    signIn: async () => true,
    signOut: async () => true,
    home: { env: (_rt, id) => ({ env: { CODEX_HOME: `/subs/${id}` } }), remove: () => undefined },
  });
  const second = opts.alone ? 'main' : await desk.add('codex', 'Secret Client');
  store.dispatch({ type: 'runtimes', runtimes: store.getState().runtimes.map((r) => (r.id === 'codex' ? { id: 'codex', label: 'Codex', available: true } : r)) });
  await desk.check();
  const rt = subscribedRuntime(plain, desk);
  const backend = rt.create({ cwd: process.cwd(), autoEdit: false, additionalDirectories: [], bridge: room });
  let resume: string | undefined;
  /** A message in the chat, as the host sends it: with the chat's own pick. */
  const send = (more: Partial<AgentRunInput> = {}): Promise<string> =>
    backend.run({
      prompt: 'hello', requesterName: 'me', viaAgent: false, context: [], scope: 'full', channel: 'ws:a', signal: new AbortController().signal,
      onEvent: (kind, text) => void store.dispatch({ type: 'agent_event', owner: 'me', requester: 'me', requestId: 'r', event: kind, text, channel: 'ws:a', ts: 1 } as never),
      onFileTouched: () => undefined, canUseTool: async () => true,
      ...(chat.model ? { model: chat.model } : {}),
      place: { cwd: process.cwd(), autoEdit: false, additionalDirectories: [], ...(resume ? { resume } : {}), onSession: (id: string) => void (resume = id) },
      ...more,
    } as AgentRunInput);
  const lines = (): string[] => store.getState().log.flatMap((l) => (l.type === 'system' && l.channel === 'ws:a' ? [l.text] : []));
  const turns = (codex: FakeCodex) => codex.sent('turn/start').map((t) => [t.model, t.effort]);
  return { store, app: () => store.getState() as AppState, desk, rt, backend, paid, free, second, change, send, lines, turns, goTo: (id: string) => desk.pick('ws:a', 'codex', id), picker: () => agentPicker(store.getState(), 'ws:a', 'claude') };
}

const models = (p: ReturnType<typeof agentPicker>): string[] => p.groups.find((g) => g.runtime === 'codex')!.models.map((m) => m.label);

describe('the models a chat can pick', () => {
  it('are its own subscription’s, in the menu and in /model, and the name shown is the model that runs', async () => {
    const w = await accounts({ model: 'gpt-6-sol' });
    expect(models(w.picker())).toEqual(['GPT-6.2-Sol', 'GPT-6-Sol', 'GPT-6-Luna']);
    expect(w.picker().label).toBe('Codex · GPT-6-Sol');
    w.goTo(w.second);
    expect(models(w.picker())).toEqual(['GPT-6-Luna', 'GPT-5.6-Luna']);
    expect(w.picker()).toMatchObject({ label: 'Codex · GPT-6-Luna', model: '' });
    expect(w.picker().groups.find((g) => g.current)?.models.find((m) => m.on)?.efforts).toEqual(['low', 'medium']);
    const rows = modelMenu(w.app(), 'ws:a', 'this conversation').options.map((o) => o.label.trim());
    expect(rows).toContain('◉ GPT-6-Luna');
    expect(rows.join()).not.toContain('Sol');
    expect(modelNameIn(w.app(), 'ws:a')).toBe('GPT-6-Luna');
    // The pick is kept: back on the account that has it, it's the one again.
    w.goTo('main');
    expect(w.picker()).toMatchObject({ label: 'Codex · GPT-6-Sol', model: 'gpt-6-sol' });
  });

  it('of a subscription whose list isn’t known are your default’s, and the pick stays', async () => {
    const w = await accounts({ model: 'gpt-6-sol' });
    w.goTo(w.second);
    w.store.dispatch({ type: 'subscription_state', states: {} });
    w.store.dispatch({ type: 'runtimes', runtimes: w.store.getState().runtimes.map((r) => (r.id === 'codex' ? { ...r, models: [{ value: 'gpt-6-sol', label: 'GPT-6-Sol', description: '' }] } : r)) });
    expect(w.picker()).toMatchObject({ label: 'Codex · GPT-6-Sol', model: 'gpt-6-sol' });
  });

  it('are Claude’s own list too, where a model that isn’t listed may still run: it’s never shown as another', async () => {
    const w = await accounts();
    const work = await w.desk.add('claude', 'Work');
    w.desk.models('claude', work, [{ value: '', label: 'Default', description: '' }, { value: 'haiku', label: 'Haiku', description: '' }]);
    w.change({ agent: undefined, model: 'claude-opus-4-1', subscription: `claude:${work}` });
    expect(w.picker().groups[0]!.models.map((m) => m.label)).toEqual(['Default', 'Haiku']);
    expect(w.picker()).toMatchObject({ model: 'claude-opus-4-1', label: 'Opus 4.1' });
  });
});

describe('a run on an account that has no such model', () => {
  it('uses that account’s default, says so once without its name, and the pick runs again where it is there', async () => {
    const w = await accounts({ model: 'gpt-6-sol' });
    await w.send();
    expect(w.lines()).toEqual([]);
    w.goTo(w.second);
    await w.send({ effort: 'high' });
    await w.send();
    expect(w.turns(w.free)).toEqual([['gpt-6-luna', 'medium'], ['gpt-6-luna', undefined]]);
    expect(w.lines()).toEqual([expect.stringMatching(/Codex.*GPT-6-Sol.*GPT-6-Luna/)]);
    expect(w.lines()[0]).not.toMatch(/Secret Client|sub-/);
    expect(w.store.getState().context['ws:a']?.model).toBe('gpt-6-luna');
    expect(w.desk.runsAs('ws:a', { ...CODEX, model: 'gpt-6-sol' })).toEqual({ ...CODEX, model: 'gpt-6-luna' });
    expect(w.desk.runsAs('ws:b', { ...CODEX, model: 'gpt-6-sol' })).toEqual({ ...CODEX, model: 'gpt-6-sol' });
    w.goTo('main');
    await w.send();
    expect(w.turns(w.paid).at(-1)).toEqual(['gpt-6-sol', undefined]);
    expect(w.lines()).toHaveLength(1);
    expect(w.desk.runsAs('ws:a', { ...CODEX, model: 'gpt-6-sol' })).toEqual({ ...CODEX, model: 'gpt-6-sol' });
  });

  it('with none picked, names the account’s own default: Codex goes on with a conversation’s last model by itself', async () => {
    const w = await accounts();
    await w.send();
    w.goTo(w.second);
    await w.send();
    expect(w.free.sent('thread/resume')[0]).toMatchObject({ model: 'gpt-6-luna' });
    expect(w.turns(w.free)).toEqual([['gpt-6-luna', undefined]]);
    expect(w.lines()).toEqual([expect.stringMatching(/GPT-6\.2-Sol.*GPT-6-Luna/)]);
    w.goTo('main');
    await w.send();
    expect(w.turns(w.paid).at(-1)).toEqual(['gpt-6.2-sol', undefined]);
    expect(w.lines()).toHaveLength(1);
  });

  it('says nothing of a Claude alias, which is never one of Codex’s', async () => {
    const w = await accounts({ model: 'opus' });
    w.goTo(w.second);
    await w.send();
    expect(w.turns(w.free)).toEqual([['gpt-6-luna', undefined]]);
    expect(w.lines()).toEqual([]);
  });

  it('follows your config’s model where the account has it', async () => {
    const w = await accounts();
    w.free.config = { model: 'gpt-5.6-luna' };
    w.goTo(w.second);
    await w.send();
    w.free.config = { model: 'gpt-6.2-sol' };
    await w.send();
    expect(w.turns(w.free).map(([m]) => m)).toEqual(['gpt-5.6-luna', 'gpt-6-luna']);
  });

  it('goes for a model picked while it runs too, with the effort that one takes', async () => {
    const w = await accounts({ model: 'gpt-5.6-luna' });
    w.goTo(w.second);
    const done: string[] = [];
    const next = { prompt: 'next', requesterName: 'me', viaAgent: false, context: [], model: 'gpt-6-sol', onEvent: () => undefined, onDone: (t: string) => void done.push(t), onError: (t: string) => void done.push(t) } as unknown as FollowUp;
    let sent = false;
    await w.send({ prompt: 'wait', effort: 'high', onSteer: (steer) => void (steer && !sent && ((sent = true), setTimeout(() => void steer.interrupt!(next, 'Stopped.'), 5))) }).catch(() => undefined);
    expect(w.turns(w.free)).toEqual([['gpt-5.6-luna', 'low'], ['gpt-6-luna', 'medium']]);
    expect(done).toHaveLength(1);
    expect(w.lines()).toHaveLength(1);
  });

  it('goes for Beluga’s own short calls, with the pick of your agent', async () => {
    const w = await accounts();
    w.desk.setDefault('codex', w.second);
    for (const picked of ['gpt-6-sol', undefined]) await w.rt.complete({ prompt: 'x', system: 'y', cwd: process.cwd(), ...(picked ? { model: picked } : {}) });
    w.free.config = { model: 'gpt-6.2-sol' };
    await w.backend.nameTask!('fix the login').catch(() => undefined);
    expect(w.free.sent('thread/start').map((t) => t.model)).toEqual(['gpt-6-luna', 'gpt-6-luna', 'gpt-6-luna']);
  });

  it('never changes a model for a list that can’t be read, or is empty', async () => {
    const w = await accounts({ model: 'gpt-6-sol' });
    w.goTo(w.second);
    w.free.models = [];
    await w.send();
    Object.defineProperty(w.free, 'models', { get: () => { throw new Error('offline'); } });
    await w.send();
    expect(w.turns(w.free).map(([m]) => m)).toEqual(['gpt-6-sol', 'gpt-6-sol']);
    expect(w.lines()).toEqual([]);
  });

  it('leaves a model alone that goes to your own gateway', async () => {
    const w = await accounts({ model: 'my-deployment' });
    w.paid.config = { model_provider: 'gw' };
    await w.send();
    expect(w.turns(w.paid)).toEqual([['my-deployment', undefined]]);
  });

  it('with only your first one asks Codex nothing more, says nothing and changes nothing', async () => {
    const w = await accounts({ alone: true, model: 'gpt-not-listed' });
    await w.send();
    expect(w.paid.requests.map((r) => r.method).filter((m) => m === 'model/list' || m === 'config/read')).toEqual([]);
    expect(w.turns(w.paid)).toEqual([['gpt-not-listed', undefined]]);
    expect(w.lines()).toEqual([]);
    expect(JSON.stringify(w.store.getState().subscriptionState)).not.toContain('models');
    expect(w.desk.runsAs('ws:a', { ...CODEX, model: 'gpt-not-listed' })).toEqual({ ...CODEX, model: 'gpt-not-listed' });
  });
});

describe('Claude’s models', () => {
  it('are asked of each subscription, and again of one that just signed in', async () => {
    const store = new Store(initialState('room'));
    let ready = false;
    let relisted = 0;
    const desk = new Subscriptions({ store, setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }), record: () => undefined, setRecord: () => undefined, card: () => undefined, status: async (_rt, env) => ({ state: env && !ready ? 'signed_out' : 'ready', models: [] }), relist: () => void relisted++, signIn: async () => true, signOut: async () => true, home: { env: (_rt, id) => ({ env: { WHO: id } }), remove: () => undefined } });
    const rt = { id: 'claude', create: (o: { signInEnv?: () => Record<string, string> }) => ({ run: async () => '', listModels: async () => [{ value: '', label: o.signInEnv?.().WHO ?? 'main', description: '' }] }) as unknown as AgentBackend } as unknown as AgentRuntime;
    const backend = subscribedRuntime(rt, desk).create({ cwd: '/', autoEdit: false, additionalDirectories: [], bridge: room });
    const kept = (): Array<string | undefined> => Object.values(store.getState().subscriptionState).map((s) => s.models?.[0]?.label);
    // Only the one you have: its list is the state's, as ever.
    expect(await backend.listModels!()).toMatchObject([{ label: 'main' }]);
    expect(kept()).toEqual([]);
    const work = await desk.add('claude', 'Work');
    await desk.check();
    expect(relisted).toBe(0);
    ready = true;
    await desk.check();
    await desk.check();
    expect(relisted).toBe(1);
    expect(await backend.listModels!()).toMatchObject([{ label: 'main' }]);
    expect(kept().sort()).toEqual(['main', work].sort());
    // What new chats can pick is the new default's.
    desk.setDefault('claude', work);
    expect(store.getState().models).toMatchObject([{ label: work }]);
  });
});
