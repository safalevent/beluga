import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeSubscriptionHome, subscriptionEnv } from '../src/agent/runtime/subscription-home.js';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { ModelDiscovery, foundRunnerId } from '../src/factory/model-discovery.js';
import { ProjectEnv } from '../src/factory/project-env.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import type { Live } from '../src/machines/setup.js';
import { ModelsHere } from '../src/machines/models-here.js';
import type { FactoryView } from '../src/shared/factory.js';
import { runnerPorts } from '../src/shared/factory-models.js';
import { localModels } from '../src/shared/local-endpoints.js';
import { waitFor } from './helpers.js';

const KEY = 'sk-lucebox-secret-0123456789';
const ADMIN = 'a'.repeat(64);
const MEMBER = 'b'.repeat(64);
let root: string;
const servers: http.Server[] = [];

/** A fake model server on a free loopback port: Ollama's /api/tags, or OpenAI's /v1/models (with a key, when it asks for one). */
async function fake(kind: 'ollama' | 'openai', models: readonly string[], key?: string): Promise<number> {
  const server = http.createServer((req, res) => {
    if (key && req.headers.authorization !== `Bearer ${key}`) return void res.writeHead(401).end('{"error":"unauthorized"}');
    if (kind === 'ollama' && req.url === '/api/tags') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: models.map((name) => ({ name })) }));
    if (kind === 'openai' && req.url === '/v1/models') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model' })) }));
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return (server.address() as net.AddressInfo).port;
}

/** A free port nothing listens on. */
async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-model-discovery-')));
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
  rmSync(root, { recursive: true, force: true });
});

describe('a factory finds its model servers by itself', () => {
  it('finds Ollama and an OpenAI-compatible server, and flags the one that needs a key until it is saved', async () => {
    const ollama = await fake('ollama', ['qwen3-coder:30b']);
    const openai = await fake('openai', ['qwen3.8-flash-next']);
    const keyed = await fake('openai', ['qwen3.8-flash-next-big'], KEY);
    const nothing = await freePort();
    const dir = path.join(root, 'factory');
    const keys = new ProjectEnv(dir);
    const d = new ModelDiscovery({ dir, keys, ports: [ollama, openai, keyed, nothing], ollamaPort: ollama });
    const found = await d.refresh();
    expect(found).toEqual([
      { port: ollama, kind: 'ollama', models: ['qwen3-coder:30b'], needsKey: false, hasKey: false },
      { port: openai, kind: 'openai', models: ['qwen3.8-flash-next'], needsKey: false, hasKey: false },
      { port: keyed, kind: 'openai', models: [], needsKey: true, hasKey: false },
    ].sort((a, b) => a.port - b.port));
    // Ollama runs on its bare address (Anthropic's format), the other on …/v1; named "<factory> · <model>".
    expect(d.runners('Lucebox')).toEqual(
      expect.arrayContaining([
        { id: foundRunnerId(ollama, 'qwen3-coder:30b'), kind: 'local', endpoint: `http://127.0.0.1:${ollama}`, model: 'qwen3-coder:30b', label: 'Lucebox · Qwen3 Coder:30b', found: true },
        { id: foundRunnerId(openai, 'qwen3.8-flash-next'), kind: 'local', endpoint: `http://127.0.0.1:${openai}/v1`, model: 'qwen3.8-flash-next', label: 'Lucebox · Qwen3.8 Flash Next', found: true },
      ]),
    );
    expect(d.runners('Lucebox')).toHaveLength(2);

    // An admin saves the key: the keyed server's models are found, the key kept 0600 with projects' variables.
    const now = await d.addServer(keyed, KEY);
    expect(now).toMatchObject({ port: keyed, needsKey: false, hasKey: true, models: ['qwen3.8-flash-next-big'] });
    expect(d.keyFor(`http://127.0.0.1:${keyed}/v1`)).toBe(KEY);
    expect(d.keyFor(`http://127.0.0.1:${openai}/v1`)).toBeUndefined();
    expect(readFileSync(path.join(dir, 'project-env', '_model-servers.env'), 'utf8')).toContain(KEY);
    expect(JSON.stringify(d.servers())).not.toContain(KEY);
    expect(JSON.stringify(d.runners('Lucebox'))).not.toContain(KEY);

    // A wrong key: still needs one, and says a key is there.
    await d.addServer(keyed, 'sk-wrong-key-000');
    expect(d.servers().find((s) => s.port === keyed)).toMatchObject({ needsKey: true, hasKey: true });
    await d.removeServer(keyed);
    expect(d.servers().find((s) => s.port === keyed)).toMatchObject({ needsKey: true, hasKey: false });
  });

  it('looks at a port an admin names, and keeps it', async () => {
    const extra = await fake('openai', ['gemma-4']);
    const dir = path.join(root, 'factory');
    const d = new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [] });
    expect(await d.refresh()).toEqual([]);
    expect(await d.addServer(extra)).toMatchObject({ port: extra, named: true, models: ['gemma-4'] });
    // A new look (a restart) still looks there.
    expect(await new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [] }).refresh()).toHaveLength(1);
  });
});

describe('a model server too busy to answer (BLG-1724)', () => {
  /** Answers with `models` only when `quick()`; else stays silent until the look gives up. */
  const busy = (quick: () => boolean) => async (_url: string, init: { readonly signal: AbortSignal }) => {
    if (!quick()) await new Promise((_r, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    return { status: 200, json: async () => ({ data: [{ id: 'gemma-4' }] }) };
  };

  it('is asked again soon after a silent start, and its models are told', async () => {
    let asked = 0;
    let told = 0;
    const dir = path.join(root, 'factory');
    const d = new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [8000], ollamaPort: 1, timeoutMs: 20, againMs: [20, 20], fetch: busy(() => ++asked > 2), onChange: () => void told++ }).start();
    try {
      await waitFor(() => d.servers().length === 1, 3_000);
      expect(told).toBe(1);
      // Answered: no more looks until the usual one.
      await new Promise((r) => setTimeout(r, 100));
      expect(asked).toBe(3);
    } finally {
      d.stop();
    }
  });

  it('keeps its models while it is silent, and loses them once nothing listens there', async () => {
    let state: 'up' | 'silent' | 'gone' = 'up';
    const answer = busy(() => state === 'up');
    const dir = path.join(root, 'factory');
    const d = new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [8000], ollamaPort: 1, timeoutMs: 20, fetch: async (url, init) => (state === 'gone' ? Promise.reject(new Error('ECONNREFUSED')) : answer(url, init)) });
    await d.refresh();
    state = 'silent';
    expect(await d.refresh()).toMatchObject([{ port: 8000, models: ['gemma-4'] }]);
    state = 'gone';
    expect(await d.refresh()).toEqual([]);
  });
});

describe('the factory with found servers', () => {
  it('runs a found keyed model with its key there, and never puts the key in a view a member or an admin gets', async () => {
    const keyed = await fake('openai', ['qwen3.8-flash-next'], KEY);
    const dir = path.join(root, 'factory');
    mkdirSync(dir, { recursive: true });
    const discovery = new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [keyed] });
    await discovery.addServer(keyed, KEY);
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
    store.dispatch({ type: 'runtimes', runtimes: [{ id: 'claude', label: 'Claude', available: true, state: 'signed_out' }] });
    const ws = { id: 'chat-found', name: 'c', path: '/p/c', kind: 'chat', createdAt: 0, askedBy: { kind: 'member', id: MEMBER, name: 'Mia' } };
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws] } as never] });
    const subs = new Subscriptions({ store, setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }), record: () => undefined, setRecord: () => undefined, card: () => undefined, status: async () => ({ state: 'ready', models: [] }), signIn: async () => true, signOut: async () => true, home: { env: subscriptionEnv, remove: removeSubscriptionHome } });
    let asker: string | undefined;
    const runs = new FactoryRuns({ store, subscriptions: subs, dir, name: () => 'Lucebox', command: () => undefined, spawn: () => ({}) as Live, discovery, asker: () => asker, isAdmin: (p) => p === ADMIN });
    const id = foundRunnerId(keyed, 'qwen3.8-flash-next');
    expect(runs.runnerList().find((r) => r.id === id)).toMatchObject({ kind: 'local', label: 'Lucebox · Qwen3.8 Flash Next', found: true });
    // The only runner there: member work runs on it, with the key, on the factory.
    expect(runs.localRun('ws:chat-found')?.target).toMatchObject({ baseUrl: `http://127.0.0.1:${keyed}/v1`, model: 'qwen3.8-flash-next', key: KEY, format: 'openai' });

    const base = { runners: [] } as unknown as FactoryView;
    for (const who of [MEMBER, ADMIN, undefined]) {
      asker = who;
      const view = runs.view(base);
      expect(JSON.stringify(view)).not.toContain(KEY);
      expect(view.runners.some((r) => r.id === id)).toBe(true);
      // Only admins see the servers, and whether a key is saved.
      expect(view.modelServers === undefined).toBe(who === MEMBER);
    }
    asker = ADMIN;
    expect(runs.view(base).modelServers).toEqual([{ port: keyed, kind: 'openai', models: ['qwen3.8-flash-next'], needsKey: false, hasKey: true }]);
    runs.stop();
  });
});

describe('a server that swapped its model (BLG-1729)', () => {
  it('its saved model is not offered as running, refuses a run with what runs instead, and comes back by itself', async () => {
    let models = ['qwen3.8-flash-next'];
    const server = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: models.map((id) => ({ id })) })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const endpoint = `http://127.0.0.1:${port}/v1`;
    const dir = path.join(root, 'factory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'runners.json'), JSON.stringify({ local: [{ id: 'local-0000beef', endpoint, model: 'qwen3.8-flash-next' }] }));
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
    const ws = { id: 'chat-0000aaaa', name: 'c', path: '/p/c', kind: 'chat', createdAt: 0, askedBy: { kind: 'member', id: MEMBER, name: 'Mia' } };
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws] } as never] });
    const subs = new Subscriptions({ store, setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }), record: () => undefined, setRecord: () => undefined, card: () => undefined, status: async () => ({ state: 'ready', models: [] }), signIn: async () => true, signOut: async () => true, home: { env: subscriptionEnv, remove: removeSubscriptionHome } });
    const discovery = new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [port] });
    let look: ((channel: string) => Promise<void>) | undefined;
    const host = { attachFactoryQueue: () => undefined, yieldRun: () => false, dropWaiting: () => 0, attachLocalRuns: (_of: unknown, before?: typeof look) => void (look = before) };
    const runs = new FactoryRuns({ store, subscriptions: subs, host, dir, name: () => 'Lucebox', command: () => undefined, spawn: () => ({}) as Live, discovery, asker: () => ADMIN, isAdmin: () => true }).attach();
    try {
      await discovery.refresh();
      const pick = { kind: 'local', endpoint, model: 'qwen3.8-flash-next' } as const;
      runs.keepRunsWith(ws.id, pick);
      expect(runs.localRun(`ws:${ws.id}`)?.target.model).toBe('qwen3.8-flash-next');
      const item = { item: { kind: 'chat', id: ws.id }, title: 'c', owned: { owner: MEMBER, access: 'open', letIn: [] }, running: false };
      expect(runs.view({ runners: [], members: [], items: [item] } as unknown as FactoryView).items[0]!.runsWith).toEqual(pick);

      // Someone starts another model there: the look before the next run sees it.
      models = ['deepseek-v4.1-flash'];
      await look!(`ws:${ws.id}`);
      const of = (m: string) => runs.runnerList().find((r) => r.kind === 'local' && r.model === m);
      expect(of('qwen3.8-flash-next')).toMatchObject({ instead: 'deepseek-v4.1-flash' });
      expect(of('deepseek-v4.1-flash')).not.toHaveProperty('instead');
      expect(() => runs.localRun(`ws:${ws.id}`)).toThrow(/qwen3\.8-flash-next: Not running on Lucebox now: deepseek-v4\.1-flash is/);
      expect(runnerPorts(runs.runnerList()).find((p) => p.port === port)?.models).toEqual(['deepseek-v4.1-flash']);
      // The chat goes on with the one that runs.
      runs.takeOver(ws.id, { kind: 'local', endpoint, model: 'deepseek-v4.1-flash' });
      expect(runs.localRun(`ws:${ws.id}`)?.target.model).toBe('deepseek-v4.1-flash');

      // Started again: no setting up. A server with several goes by the name itself.
      models = ['qwen3.8-flash-next'];
      await discovery.refresh();
      expect(of('qwen3.8-flash-next')).not.toHaveProperty('instead');
      models = ['a', 'b'];
      await discovery.refresh();
      expect(of('qwen3.8-flash-next')).not.toHaveProperty('instead');
    } finally {
      runs.stop();
      server.close();
    }
  });
});

describe('a factory’s found models on a member’s Mac (BLG-1643)', () => {
  it('lists them in the picker as "<factory> · <model>", and a request to a keyed one works through the forward with the key added on the factory', async () => {
    const seen: Array<string | undefined> = [];
    const keyed = await fake('openai', ['qwen3.8-flash-next'], KEY);
    // What reached the server: the factory's key, never the member's.
    servers.at(-1)!.prependListener('request', (req: http.IncomingMessage) => void seen.push(req.headers.authorization));
    const ollama = await fake('ollama', ['gemma4:12b']);
    const dir = path.join(root, 'factory');
    const discovery = new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [ollama, keyed], ollamaPort: ollama });
    await discovery.addServer(keyed, KEY);
    const runners = discovery.runners('Lucebox');
    expect(runners).toHaveLength(2);

    // The member's Mac: the factory's view (its runners, no key), and a tunnel that is the factory's member link.
    const endpoints = new Map<string, { id: string; label: string; baseUrl: string; key?: string; models: readonly string[]; format?: string }>();
    let n = 0;
    const models = new ModelsHere({
      file: path.join(root, 'member', 'models-here.json'),
      computer: () => undefined,
      openPort: async (_id, port) => discovery.memberConnect(port),
      saveEndpoint: (c) => {
        const id = c.id ?? `ep-${++n}`;
        const was = endpoints.get(id);
        endpoints.set(id, { id, label: c.label, baseUrl: c.baseUrl, models: c.models ?? was?.models ?? [], ...((c.key ?? was?.key) ? { key: c.key ?? was?.key } : {}), ...(c.format ? { format: c.format } : {}) });
        return id;
      },
      removeEndpoint: (id) => void endpoints.delete(id),
      endpoint: (id) => endpoints.get(id),
      look: async () => undefined,
      factories: () => [{ id: 'fedcba9876543210', name: 'Lucebox', runners }],
    });
    mkdirSync(path.join(root, 'member'), { recursive: true });
    try {
      await models.syncFactories();
      const rows = localModels([...endpoints.values()].map((e) => ({ id: e.id, label: e.label, models: e.models })));
      expect(rows.map((r) => r.label).sort()).toEqual(['Lucebox · Gemma4:12b', 'Lucebox · Qwen3.8 Flash Next']);

      const forward = [...endpoints.values()].find((e) => e.models.includes('qwen3.8-flash-next'))!;
      const r = await fetch(`${forward.baseUrl}/models`, { headers: { authorization: `Bearer ${forward.key}` } });
      expect(r.status).toBe(200);
      expect(seen.at(-1)).toBe(`Bearer ${KEY}`);
      // Nothing on the member's Mac holds the factory's key.
      expect(JSON.stringify([...endpoints.values()])).not.toContain(KEY);
      expect(JSON.stringify(models.list())).not.toContain(KEY);
    } finally {
      await models.closeAll();
      discovery.stop();
    }
  });
});
