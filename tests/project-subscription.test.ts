import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_CAPABILITIES } from '../src/agent/runtime/claude/index.js';
import { CODEX_CAPABILITIES } from '../src/agent/runtime/codex/index.js';
import type { AgentRuntime, CompletionRequest } from '../src/agent/runtime/types.js';
import { sideCalls } from '../src/agent/side-calls.js';
import type { AgentBackend, AgentRunInput, CallFor } from '../src/agent/types.js';
import { LOCAL_SETTINGS } from '../src/machines/sync.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { PeerClient } from '../src/net/peer-client.js';
import { Settings } from '../src/shared/settings-schema.js';
import { agentPicker } from '../src/shared/agent-picker.js';
import { MAIN_SUBSCRIPTION, addSubscription, chosenSubscription, removeSubscription, setDefaultSubscription, setProjectSubscription, stateKey, subscribedModels } from '../src/shared/subscriptions.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** A project's own default subscription, between a chat's pick and the provider's default. */

const WORK = 'sub-aaaaaaaa';
const SIDE = 'sub-bbbbbbbb';
const CODEX_WORK = 'sub-cccccccc';
const two = addSubscription(addSubscription({}, 'claude', WORK, 'Work'), 'claude', SIDE, 'Side');
const API = 'p-api';
const WEB = 'p-web';

describe('which one a chat runs on', () => {
  const s = setProjectSubscription(setDefaultSubscription(two, 'claude', SIDE), 'claude', API, WORK);

  it('its pick, then its project’s default, then the provider’s', () => {
    expect(chosenSubscription(s, 'claude', { picked: stateKey('claude', 'main'), project: API })).toEqual({ id: 'main', from: 'chat' });
    expect(chosenSubscription(s, 'claude', { project: API })).toEqual({ id: WORK, from: 'project' });
    expect(chosenSubscription(s, 'claude', { project: WEB })).toEqual({ id: SIDE, from: 'default' });
    expect(chosenSubscription(s, 'claude')).toEqual({ id: SIDE, from: 'default' });
  });

  it('each provider apart: a project’s Claude one says nothing of Codex', () => {
    expect(chosenSubscription(s, 'codex', { project: API })).toEqual({ id: 'main', from: 'default' });
  });

  it('set back to nothing, or removed, the project follows the provider’s again, with nothing left in the settings', () => {
    expect(setProjectSubscription(s, 'claude', API, undefined)).toEqual(setDefaultSubscription(two, 'claude', SIDE));
    const gone = removeSubscription(setProjectSubscription(s, 'claude', WEB, SIDE), 'claude', WORK);
    expect(gone.claude?.projects).toEqual({ [WEB]: SIDE });
    expect(chosenSubscription(gone, 'claude', { project: API })).toEqual({ id: SIDE, from: 'default' });
  });

  it('one project’s written badly in the settings costs only itself', () => {
    const settings = { claude: { ...two.claude, projects: { [API]: SIDE, [WEB]: '../x', '': SIDE } } };
    expect(Settings.parse({ subscriptions: settings }).subscriptions.claude?.projects).toEqual({ [API]: SIDE });
    expect(Settings.parse({ subscriptions: { claude: { ...two.claude, projects: 'no' } } }).subscriptions.claude?.extra).toHaveLength(two.claude!.extra.length);
  });

  it('is kept in this computer’s settings, and never synced to your others', () => {
    expect(Settings.parse(JSON.parse(JSON.stringify({ subscriptions: s }))).subscriptions).toEqual(s);
    expect(LOCAL_SETTINGS).toContain('subscriptions');
  });
});

describe('a project’s default at work', () => {
  function world() {
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'identity', selfId: 'me', isHost: true });
    const records = new Map<string, Partial<Workspace>>([
      ['a', { projectId: API }],
      ['b', { projectId: API }],
      ['old', { projectId: API, archived: true } as Partial<Workspace>],
      ['cx', { projectId: API, agent: { runtime: 'codex', label: 'Codex' } }],
      ['w', { projectId: WEB }],
    ]);
    const show = (): void => {
      const of = (id: string) => [...records].filter(([, r]) => r.projectId === id).map(([wid, r]) => ({ id: wid, name: wid, path: `/${id}/trees/${wid}`, kind: 'worktree', createdAt: 0, ...r }));
      store.dispatch({ type: 'projects', projects: [API, WEB].map((id) => ({ id, name: id, root: `/${id}`, workspaces: of(id) })) as unknown as Project[] });
    };
    store.dispatch({ type: 'prefs', prefs: { subscriptions: two } });
    show();
    const desk = new Subscriptions({
      store,
      setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }),
      record: (id) => records.get(id),
      setRecord: (id, subscription) => (records.set(id, { ...records.get(id), subscription }), show()),
      card: () => undefined,
      status: async () => ({ state: 'ready', models: [] }),
      signIn: async () => true,
      signOut: async () => true,
      home: { env: (runtime, id) => ({ env: { DIR: `${runtime}:${id}` } }), remove: () => undefined },
    });
    const lines = (): Record<string, string[]> => {
      const out: Record<string, string[]> = {};
      for (const l of store.getState().log) if (l.type === 'system') (out[l.channel] ??= []).push(l.text);
      return out;
    };
    return { store, desk, lines, on: (at: CallFor) => desk.chosen('claude', at) };
  }

  it('its chats with no pick follow it, also when it changes later; one with a pick stays', () => {
    const w = world();
    w.desk.pick('ws:b', 'claude', SIDE);
    w.desk.setProject('claude', API, WORK);
    expect(['a', 'b', 'w'].map((id) => w.on({ channel: `ws:${id}` }))).toEqual([WORK, SIDE, 'main']);
    w.desk.setProject('claude', API, 'main');
    w.desk.setDefault('claude', SIDE);
    expect(['a', 'b', 'w'].map((id) => w.on({ channel: `ws:${id}` }))).toEqual(['main', SIDE, SIDE]);
    w.desk.setProject('claude', API, null);
    expect(w.on({ channel: 'ws:a' })).toBe(SIDE);
    // The card and Settings speak of the provider's default alone.
    expect(w.desk.defaultEnv('claude')?.()).toEqual({ DIR: `claude:${SIDE}` });
  });

  it('work with no chat follows the project it is for, named or by its folder; work with neither, the provider’s', () => {
    const w = world();
    w.desk.setProject('claude', API, WORK);
    expect(w.on({ project: API })).toBe(WORK);
    expect(w.on({ dir: `/${API}/src` })).toBe(WORK);
    expect(w.on({ dir: `/${API}/trees/a/src` })).toBe(WORK);
    expect(w.on({ dir: `/${WEB}` })).toBe('main');
    expect(w.on({ channel: 'room', dir: '/somewhere' })).toBe('main');
    expect(w.on({ channel: 'room' })).toBe('main');
    expect(w.on({})).toBe('main');
  });

  it('refuses one that isn’t there, and a project that isn’t', () => {
    const w = world();
    expect(() => w.desk.setProject('claude', API, 'sub-99999999')).toThrow();
    expect(() => w.desk.setProject('claude', 'nope', WORK)).toThrow();
  });

  it('removed: the project is back to nothing set, and its chats on that agent say what they use now', async () => {
    const w = world();
    w.desk.setProject('claude', API, WORK);
    w.desk.pick('ws:b', 'claude', SIDE);
    w.desk.pick('ws:w', 'claude', WORK);
    await w.desk.remove('claude', WORK);
    expect(w.store.getState().prefs.subscriptions.claude?.projects).toBeUndefined();
    expect(Object.keys(w.lines()).sort()).toEqual(['ws:a', 'ws:w']);
    expect(w.lines()['ws:a']![0]).toContain('your default one');
  });

  it('a chat whose own pick is removed goes on with its project’s, and says so', async () => {
    const w = world();
    w.desk.setProject('claude', API, SIDE);
    w.desk.pick('ws:a', 'claude', WORK);
    await w.desk.remove('claude', WORK);
    expect(w.on({ channel: 'ws:a' })).toBe(SIDE);
    expect(w.lines()['ws:a']![0]).toContain('project’s default one');
    expect(JSON.stringify(w.lines())).not.toMatch(/Work|Side/);
  });
});

describe('every call Beluga makes for a project', () => {
  beforeEach(() => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-project-sub-')));
    for (const [name, dir] of [['BELUGA_HOME', 'beluga'], ['BELUGA_CLAUDE_HOME', 'claude'], ['BELUGA_CODEX_HOME', 'codex']] as const) {
      mkdirSync(path.join(root, dir));
      vi.stubEnv(name, path.join(root, dir));
    }
  });
  afterEach(() => vi.unstubAllEnvs());

  /** A session on runtimes that say which sign-in each call and run had ('main': none set). */
  function session(agent: 'claude' | 'codex') {
    const asked: string[] = [];
    const folder = (env?: Readonly<Record<string, string>>): string => path.basename(env?.CLAUDE_CONFIG_DIR ?? env?.CODEX_HOME ?? 'main');
    const fake = (id: 'claude' | 'codex'): AgentRuntime => {
      const complete = async (req: CompletionRequest): Promise<string> => (asked.push(`${id} ${folder(req.signInEnv?.())}`), 'x');
      return {
        id,
        label: id,
        capabilities: id === 'codex' ? CODEX_CAPABILITIES : CLAUDE_CAPABILITIES,
        create: (opts) => ({ run: async () => (asked.push(`${id} ${folder(opts.signInEnv?.())}`), 'ran'), ...sideCalls((req) => complete({ ...req, ...(opts.signInEnv ? { signInEnv: opts.signInEnv } : {}) }), opts.cwd) }) as unknown as AgentBackend,
        complete,
      };
    };
    const runtimes = [fake('claude'), fake('codex')];
    const store = new Store(initialState('room'));
    const cwd = process.env.BELUGA_HOME!;
    const s = new Session({
      client: new PeerClient({ url: 'ws://127.0.0.1:1', keys: deriveKeys(generateSecret()), profile: { name: 'kay', shares: [], agent: true } }),
      store,
      shares: new ShareService([]),
      agentCwd: cwd,
      runtime: { runtimes: (id = 'claude') => runtimes.find((r) => r.id === id), options: { cwd, autoEdit: false, additionalDirectories: [] } },
    });
    store.dispatch({ type: 'projects', projects: [{ id: API, name: 'api', root: '/api', workspaces: [] }] as unknown as Project[] });
    let subscriptions = setProjectSubscription(two, 'claude', API, WORK);
    subscriptions = setProjectSubscription(addSubscription(subscriptions, 'codex', CODEX_WORK, 'Work'), 'codex', API, CODEX_WORK);
    store.dispatch({ type: 'prefs', prefs: { subscriptions, defaultAgent: { runtime: agent, label: agent } } });
    const ran = async (call: () => Promise<unknown>): Promise<string[]> => (asked.splice(0), await call().catch(() => undefined), [...new Set(asked)]);
    return { s, ran };
  }

  const calls: Record<string, (s: Session) => Promise<unknown>> = {
    'names a worktree': (s) => s.nameTask('fix it', undefined, API),
    'names a plan': (s) => s.titlePlan('a goal', API),
    'fixes a setup': (s) => s.fixSetup('/api/trees/x', 'npm i', 'no'),
    'fixes a run command': (s) => s.fixRun('/api', 'npm start', 'no'),
    'works its commands out': (s) => s.workOutScripts('/api', { setup: true, run: true }),
    'drafts a task': (s) => s.draftTask('fix it', { labels: [], projectId: API }),
    'describes it': (s) => s.describeProject('/api', 'api'),
    'reviews a pull request': (s) => s.reviewPr({ dir: '/api', number: 1, base: 'main' }),
    'stands in for you': (s) => s.standIn({ prompt: 'p', system: 's' }, undefined, { project: API }),
  };

  it.each(Object.keys(calls))('%s: on its subscription, with either agent', async (what) => {
    const claude = session('claude');
    expect(await claude.ran(() => calls[what]!(claude.s))).toEqual([`claude ${WORK}`]);
    const codex = session('codex');
    expect(await codex.ran(() => calls[what]!(codex.s))).toEqual([`codex ${CODEX_WORK}`]);
  });

  it('and for no project: on the provider’s default', async () => {
    const { s, ran } = session('claude');
    expect(await ran(() => s.nameTask('fix it'))).toEqual(['claude main']);
    expect(await ran(() => s.describeProject('/elsewhere', 'x'))).toEqual(['claude main']);
    expect(await ran(() => s.answerChat({ system: 's', prompt: 'p', images: [], signal: new AbortController().signal }))).toEqual(['claude main']);
  });

  it('a run with no chat of its own (a friend’s task in the project’s folder) follows the folder', async () => {
    const { s, ran } = session('claude');
    const run = (cwd: string) => s.backend!.run({ prompt: 'x', channel: 'room', signal: new AbortController().signal, place: { cwd, additionalDirectories: [], autoEdit: false, onSession: () => undefined }, onEvent: () => undefined } as unknown as AgentRunInput);
    expect(await ran(() => run('/api'))).toEqual([`claude ${WORK}`]);
    expect(await ran(() => run('/tmp'))).toEqual(['claude main']);
  });
});

describe('what a project’s new work can pick', () => {
  const lists = { [`codex:${MAIN_SUBSCRIPTION}`]: ['sol', 'luna'], [`codex:${WORK}`]: ['luna'] };
  const state = {
    runtimes: [{ id: 'claude', label: 'Claude', available: true }, { id: 'codex', label: 'Codex', available: true }],
    models: [],
    prefs: { subscriptions: setProjectSubscription(addSubscription({}, 'codex', WORK, 'Work'), 'codex', API, WORK) },
    projects: [{ workspaces: [{ id: 'a', projectId: API, agent: { runtime: 'codex', label: 'Codex' }, model: 'sol' }, { id: 'w', projectId: WEB, agent: { runtime: 'codex', label: 'Codex' }, model: 'sol' }] }],
    subscriptionState: Object.fromEntries(Object.entries(lists).map(([key, ids]) => [key, { models: ids.map((id, i) => ({ value: i ? id : '', label: id.toUpperCase(), description: '' })).concat({ value: ids[0]!, label: ids[0]!.toUpperCase(), description: '' }) }])),
  };
  const codex = (p: ReturnType<typeof agentPicker>): string[] => [...new Set(p.groups.find((g) => g.runtime === 'codex')!.models.map((m) => m.label))];

  it('is what its default subscription has: a chat with no pick, and one not made yet', () => {
    expect([codex(agentPicker(state, 'ws:a')), codex(agentPicker(state, 'ws:w'))]).toEqual([['LUNA'], ['SOL', 'LUNA']]);
    expect(agentPicker(state, 'ws:a').label).toBe('Codex · LUNA');
    const draft = { runtime: 'codex', label: 'Codex', model: 'sol' };
    expect(codex(agentPicker(state, 'draft', 'claude', draft, API))).toEqual(['LUNA']);
    expect(agentPicker(state, 'draft', 'claude', draft, API).label).toBe('Codex · LUNA');
    expect(agentPicker(state, 'draft', 'claude', draft).label).toBe('Codex · SOL');
  });

  it('for a thread in another project, is that one’s, unless its parent has a pick of its own', () => {
    const of = (more: object, at: { channel?: string; project?: string }): string[] | undefined => subscribedModels({ ...state, projects: [{ workspaces: [{ id: 'w', projectId: WEB, ...more }] }] }, at, 'codex')?.map((m) => m.label);
    expect(of({}, { channel: 'ws:w', project: API })).toEqual(['LUNA', 'LUNA']);
    expect(of({ subscription: 'codex:main' }, { channel: 'ws:w', project: API })).toContain('SOL');
  });
});
