import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { DaemonServer } from '../src/daemon/server.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import { parseClientFrame } from '../src/ipc/protocol.js';
import { StateCache } from '../src/machines/cache.js';
import type { Project } from '../src/workspaces/types.js';
import { waitFor } from './helpers.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

const TOKEN = 'a'.repeat(32);
const ID = 'sub-aaaaaaaa';
const PRIVATE = /Secret Client|sub-aaaaaaaa|Max 20x|"claude:main"|@example\.com|Only Theirs|env-hash/;
const MODELS = [{ value: 'theirs', label: 'Only Theirs', description: '' }];

/** This computer's Beluga, with a subscription, and a door for your app elsewhere. */
async function computer() {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'prefs', prefs: { subscriptions: { claude: { mainName: 'Secret Client main', extra: [{ id: ID, name: 'Secret Client' }], default: ID } }, subscriptionPicks: { 'mac:1': `claude:${ID}` } } });
  store.dispatch({ type: 'subscription_state', states: { 'claude:main': { signedIn: true, email: 'maya@example.com', models: MODELS, usage: { plan: 'Max 20x', updatedAt: 1 } } } });
  const projects = (name: string) => [{ id: 'p', name, root: '/p', workspaces: [{ id: 'a', name: 'a', path: '/p/a', kind: 'worktree', createdAt: 0, subscription: `claude:${ID}`, envSnapshot: { '.env\0DB_PASSWORD': 'env-hash' }, envKept: { '.env': 'env-hash' } }] }] as unknown as Project[];
  store.dispatch({ type: 'projects', projects: projects('api') });
  const session = { store, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
  const daemon = new DaemonServer({ session: session as never, token: TOKEN, version: '1.0.0' });
  const port = await daemon.listen();
  cleanup.push(() => daemon.close());
  // The door (machines/door.ts): the screen's link, let in as one of kind `machine`.
  const door = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  door.on('connection', (ws) => ws.once('message', (raw) => daemon.serveAsMachine(ws, parseClientFrame(String(raw)) as never)));
  await new Promise((resolve) => door.once('listening', resolve));
  cleanup.push(() => door.close());
  const screen = async (at: number) => {
    const client = await SocketClient.connect({ url: `ws://127.0.0.1:${at}`, token: TOKEN, kind: 'test', version: '1.0.0' });
    cleanup.push(() => client.close());
    return client;
  };
  return { store, projects, here: () => screen(port), elsewhere: () => screen((door.address() as { port: number }).port) };
}

describe('your subscriptions on your other computers', () => {
  it('their names, plans, usage and picks never get there: not when a screen opens, not as they change', async () => {
    const c = await computer();
    const [mine, theirs] = [await c.here(), await c.elsewhere()];
    expect(JSON.stringify(mine.store.getState())).toMatch(PRIVATE);
    expect(JSON.stringify(theirs.store.getState())).not.toMatch(PRIVATE);

    c.store.dispatch({ type: 'prefs', prefs: { model: 'opus', subscriptions: { claude: { extra: [{ id: ID, name: 'Secret Client 2' }] } }, subscriptionPicks: { 'mac:2': `claude:${ID}` } } });
    c.store.dispatch({ type: 'subscription_state', states: { [`claude:${ID}`]: { email: 'maya@example.com', models: MODELS, usage: { plan: 'Max 20x', updatedAt: 2 } } } });
    c.store.dispatch({ type: 'projects', projects: c.projects('renamed') });
    c.store.dispatch({ type: 'system', text: 'after', id: 'm1', ts: 1 });
    for (const screen of [mine, theirs]) await waitFor(() => screen.store.getState().log.some((l) => l.id === 'm1'));
    expect(JSON.stringify(mine.store.getState())).toContain('Secret Client 2');
    expect(JSON.stringify(theirs.store.getState())).not.toMatch(PRIVATE);
    // The rest of each action still arrives, in order.
    expect(theirs.store.getState()).toMatchObject({ prefs: { model: 'opus' }, projects: [{ name: 'renamed', workspaces: [{ id: 'a' }] }] });
  });

  it('so what’s saved there has none of it', async () => {
    const c = await computer();
    const theirs = await c.elsewhere();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-cache-'));
    const cache = new StateCache({ dir, saveMs: 1 });
    cache.reset('mini', theirs.store.getState(), 1, '1.0.0');
    await waitFor(() => readdirSync(dir).some((f) => f.endsWith('.json')));
    await cache.flush();
    for (const f of readdirSync(dir)) expect(readFileSync(path.join(dir, f), 'utf8')).not.toMatch(PRIVATE);
  });
});
