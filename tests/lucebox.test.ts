import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { endpointEnv, wireFor } from '../src/agent/runtime/local.js';
import { OpenAIBridge } from '../src/agent/runtime/openai-bridge.js';
import { removeSubscriptionHome, subscriptionEnv } from '../src/agent/runtime/subscription-home.js';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { ModelDiscovery } from '../src/factory/model-discovery.js';
import { ProjectEnv } from '../src/factory/project-env.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import type { Live } from '../src/machines/setup.js';
import type { FactoryView, Runner } from '../src/shared/factory.js';
import { runnerPorts } from '../src/shared/factory-models.js';

/**
 * A factory on a Lucebox (BLG-1731), against a stand-in for its gateway and its engine: the shapes
 * are those of lucebox-manage 0.10.22 and luce_server, as read on a real one. Nothing here talks to a Lucebox.
 */
const KEY = 'sk-lucebox-secret-0123456789';
const MEMBER = 'b'.repeat(64);
const QWEN = 'qwen3.8-flash-next';
const DEEPSEEK = 'deepseek-v4.1-flash';
const PARTNER = 'glm-5.3-private';

interface Seen {
  readonly url: string;
  readonly auth: string | undefined;
}
let root: string;
const servers: http.Server[] = [];
const cleanups: Array<() => unknown> = [];

async function listen(handler: http.RequestListener, port = 0): Promise<number> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  servers.push(server);
  return (server.address() as net.AddressInfo).port;
}
const close = (port: number): Promise<unknown> => {
  const at = servers.findIndex((s) => (s.address() as net.AddressInfo | null)?.port === port);
  const [server] = servers.splice(at, 1);
  server!.closeAllConnections();
  return new Promise((resolve) => server!.close(resolve));
};

const entry = (id: string, owner = 'luce'): object => ({ id, object: 'model', owned_by: owner, created: 1_700_000_000, context_length: 204_800 });

/** The box: what its engine runs now (none: the engine is down), its cloud partner when Cloud help is on, and what reached the gateway. */
class Box {
  model: string | undefined = QWEN;
  partner: string | undefined;
  readonly seen: Seen[] = [];
  engine = 0;
  gateway = 0;

  async start(): Promise<this> {
    this.engine = await listen((_req, res) => (this.model ? json(res, 200, { object: 'list', data: [entry(this.model)] }) : void res.destroy()));
    this.gateway = await listen((req, res) => {
      const refuse = (status: number, message: string): void => json(res, status, { error: { message, type: 'lucebox_proxy_error' } }, { server: 'LuceboxPrivateAPI/0.1 Python/3.12' });
      this.seen.push({ url: req.url ?? '', auth: req.headers.authorization });
      req.resume();
      if (req.headers.authorization !== `Bearer ${KEY}`) return refuse(401, 'Invalid Lucebox API key');
      if (!this.model) return refuse(502, 'The local model server is unavailable');
      // A list passed on from the engine: no sign of the gateway on it.
      if (req.url === '/v1/models') return json(res, 200, { object: 'list', data: [entry(this.model), ...(this.partner ? [entry(this.partner, 'lucebox')] : [])] });
      json(res, 200, { type: 'message', role: 'assistant', model: this.model, content: [{ type: 'text', text: 'hello' }] });
    });
    return this;
  }
}
const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => void res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));

function discoveryOf(box: Box): ModelDiscovery {
  const dir = path.join(root, 'factory');
  mkdirSync(dir, { recursive: true });
  return new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [box.engine, box.gateway], ollamaPort: 1, enginePort: box.engine });
}

/** The factory's runs on that box, with one member's chat that picked Qwen at the engine's own port. */
function factoryOn(box: Box, discovery: ModelDiscovery): FactoryRuns {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
  store.dispatch({ type: 'runtimes', runtimes: [{ id: 'claude', label: 'Claude', available: true, state: 'signed_out' }] });
  const ws = (id: string): object => ({ id, name: id, path: `/p/${id}`, kind: 'chat', createdAt: 0, askedBy: { kind: 'member', id: MEMBER, name: 'Mia' } });
  store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws('chat-old'), ws('chat-new')] } as never] });
  const subs = new Subscriptions({ store, setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }), record: () => undefined, setRecord: () => undefined, card: () => undefined, status: async () => ({ state: 'ready', models: [] }), signIn: async () => true, signOut: async () => true, home: { env: subscriptionEnv, remove: removeSubscriptionHome } });
  const runs = new FactoryRuns({ store, subscriptions: subs, dir: path.join(root, 'factory'), name: () => 'Lucebox', command: () => undefined, spawn: () => ({}) as Live, discovery, asker: () => undefined, isAdmin: () => true });
  cleanups.push(() => runs.stop());
  runs.keepRunsWith('chat-old', { kind: 'local', endpoint: `http://127.0.0.1:${box.engine}/v1`, model: QWEN });
  return runs;
}
const locals = (runs: FactoryRuns): Array<Extract<Runner, { kind: 'local' }>> => runs.runnerList().flatMap((r) => (r.kind === 'local' ? [r] : []));

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-lucebox-')));
});
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  await Promise.all(servers.splice(0).map((s) => (s.closeAllConnections(), new Promise((resolve) => s.close(resolve)))));
  rmSync(root, { recursive: true, force: true });
});

describe('a factory on a Lucebox', () => {
  it('recognises the gateway without a key, and works as before until it has one', async () => {
    const box = await new Box().start();
    const discovery = discoveryOf(box);
    const runs = factoryOn(box, discovery);
    await discovery.refresh();
    expect(discovery.servers().find((s) => s.port === box.gateway)).toMatchObject({ lucebox: true, needsKey: true, hasKey: false, panel: expect.stringMatching(/:7744\/#apps$/) });
    expect(locals(runs)).toMatchObject([{ endpoint: `http://127.0.0.1:${box.engine}/v1`, model: QWEN }]);
    expect(runs.localRun('ws:chat-old')?.target).toMatchObject({ baseUrl: `http://127.0.0.1:${box.engine}/v1`, format: 'openai' });

    // A key it refuses isn't kept, so a typing error changes nothing.
    await expect(discovery.addServer(box.gateway, 'sk-wrong')).rejects.toThrow(/refused that key/);
    expect(discovery.servers().find((s) => s.port === box.gateway)).toMatchObject({ needsKey: true, hasKey: false });
    expect(locals(runs)).toHaveLength(1);
  });

  it('does not take another server that asks for a key for one', async () => {
    const plain = await listen((_req, res) => json(res, 401, { error: { type: 'lucebox_proxy_error' } }, { server: 'nginx' }));
    const other = await listen((_req, res) => json(res, 401, { error: { type: 'invalid_api_key' } }, { server: 'LuceboxPrivateAPI/0.1' }));
    const dir = path.join(root, 'factory');
    const found = await new ModelDiscovery({ dir, keys: new ProjectEnv(dir), ports: [plain, other], ollamaPort: 1 }).refresh();
    expect(found.map((s) => s.lucebox)).toEqual([undefined, undefined]);
  });

  it('with its key, works through the gateway only: one row per model, old picks carried over, limits set, the key kept', async () => {
    const box = await new Box().start();
    const discovery = discoveryOf(box);
    const runs = factoryOn(box, discovery);
    await discovery.addServer(box.gateway, KEY);
    const gateway = `http://127.0.0.1:${box.gateway}`;
    expect(locals(runs)).toMatchObject([{ endpoint: gateway, model: QWEN, lucebox: true }]);
    expect(runnerPorts(runs.runnerList())).toEqual([{ port: box.gateway, prefix: '', models: [QWEN], lucebox: true }]);
    const target = runs.localRun('ws:chat-old')!.target;
    expect(target).toMatchObject({ baseUrl: gateway, model: QWEN, format: 'anthropic', context: 204_800, output: 32_768 });
    const item = { item: { kind: 'chat', id: 'chat-old' }, title: 'c', owned: { owner: MEMBER, access: 'open', letIn: [] }, running: false };
    const view = runs.view({ runners: [], members: [], items: [item] } as unknown as FactoryView);
    expect(view.items[0]!.runsWith).toEqual({ kind: 'local', endpoint: gateway, model: QWEN });
    expect(JSON.stringify(view)).not.toContain(KEY);

    // Claude Code calls /v1/messages itself; its key is the bridge's own, as its shell could print it.
    const bridge = new OpenAIBridge();
    cleanups.push(() => bridge.close());
    const wire = await wireFor(target, (t) => bridge.route(t));
    const env = endpointEnv(target, '/tmp/x', wire);
    expect(JSON.stringify(env)).not.toContain(KEY);
    expect(env).toMatchObject({ CLAUDE_CODE_MAX_CONTEXT_TOKENS: '204800', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32768' });
    const ask = (): Promise<Response> => fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages?beta=true`, { method: 'POST', headers: { authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}` }, body: '{}' });
    expect((await ask()).status).toBe(200);
    expect(box.seen.at(-1)).toEqual({ url: '/v1/messages?beta=true', auth: `Bearer ${KEY}` });
    expect((await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, { method: 'POST', headers: { authorization: 'Bearer x' }, body: '{}' })).status).toBe(401);

    // It stops in the middle of a run: Lucebox's reason, in the shape Claude Code reads, and no more tries.
    box.model = undefined;
    const refused = await ask();
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ type: 'error', error: { message: expect.stringMatching(/^The local model server is unavailable\. No model runs on Lucebox now/) } });
  });

  it('a model that stopped is refused with what runs, and the chat goes on with that one', async () => {
    const box = await new Box().start();
    const discovery = discoveryOf(box);
    const runs = factoryOn(box, discovery);
    await discovery.addServer(box.gateway, KEY);
    box.model = DEEPSEEK;
    await discovery.refresh();
    expect(() => runs.localRun('ws:chat-old')).toThrow(/deepseek-v4\.1-flash is\. Pick deepseek-v4\.1-flash, or start qwen3\.8-flash-next in the Lucebox panel/);
    runs.takeOver('chat-old', { kind: 'local', endpoint: `http://127.0.0.1:${box.gateway}`, model: DEEPSEEK });
    expect(runs.localRun('ws:chat-old')?.target.model).toBe(DEEPSEEK);

    box.model = undefined;
    await discovery.refresh();
    expect(() => runs.localRun('ws:chat-old')).toThrow(/The local model server is unavailable/);
  });

  it('never goes around the gateway while it is down, after a restart too', async () => {
    const box = await new Box().start();
    await discoveryOf(box).addServer(box.gateway, KEY);
    await close(box.gateway);
    const again = discoveryOf(box);
    const runs = factoryOn(box, again);
    await again.refresh();
    expect(locals(runs)).toEqual([]);
    expect(() => runs.localRun('ws:chat-old')).toThrow(/gateway doesn’t answer/);
    // An admin forgets the key: as on any computer again.
    await again.removeServer(box.gateway);
    expect(locals(runs)).toMatchObject([{ endpoint: `http://127.0.0.1:${box.engine}/v1` }]);
  });

  it('a cloud model says so, can’t be run and is never the default', async () => {
    const box = await new Box().start();
    box.partner = PARTNER;
    const discovery = discoveryOf(box);
    // One an admin saved by hand comes before the found ones.
    mkdirSync(path.join(root, 'factory'), { recursive: true });
    writeFileSync(path.join(root, 'factory', 'runners.json'), JSON.stringify({ local: [{ id: 'local-0000beef', endpoint: `http://127.0.0.1:${box.gateway}/v1`, model: PARTNER }] }));
    const runs = factoryOn(box, discovery);
    await discovery.addServer(box.gateway, KEY);
    expect(locals(runs).map((r) => [r.model, r.cloud])).toEqual([[PARTNER, 'model'], [QWEN, 'openai']]);
    expect(runs.localRun('ws:chat-new')?.target.model).toBe(QWEN);
    runs.keepRunsWith('chat-new', { kind: 'local', endpoint: `http://127.0.0.1:${box.gateway}`, model: PARTNER });
    expect(() => runs.localRun('ws:chat-new')).toThrow(/Runs in the cloud.*Pick qwen3\.8-flash-next/);
    expect(runnerPorts(runs.runnerList())[0]?.models).toEqual([QWEN]);
    expect(readFileSync(path.join(root, 'factory', 'model-ports.json'), 'utf8')).not.toContain(KEY);
  });
});
