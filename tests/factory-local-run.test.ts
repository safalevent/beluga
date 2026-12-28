import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeSubscriptionHome, subscriptionEnv } from '../src/agent/runtime/subscription-home.js';
import { Session } from '../src/core/session.js';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { type LocalRun, localRunOf, runnerFormat } from '../src/factory/local-run.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { RunsWithWait } from '../src/factory/runs-with.js';
import type { Live } from '../src/machines/setup.js';
import { type Hub } from '../src/net/hub.js';
import type { Runner } from '../src/shared/factory.js';

const A = 'a'.repeat(64);
const URL = 'http://127.0.0.1:8080/v1';
const MODEL = 'qwen3.8-flash-next';
const RUNNER: Runner = { id: 'local-0000beef', kind: 'local', endpoint: URL, model: MODEL, label: `${MODEL} on lucebox` };
const saved = { ...process.env };
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-local-')));
  process.env.BELUGA_HOME = path.join(root, '.beluga');
  process.env.BELUGA_CLAUDE_HOME = path.join(root, '.claude');
  mkdirSync(path.join(root, '.claude'), { recursive: true });
});
let hub: Hub | undefined;
const sessions: Session[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  await hub?.close();
  hub = undefined;
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

describe('a factory item on a local model', () => {
  it('runs a pick of one of its local runners there, in the format its address speaks', () => {
    expect(localRunOf({ kind: 'local', endpoint: `${URL}/`, model: MODEL }, [RUNNER], 'lucebox')).toEqual({ runtime: 'local', target: { label: RUNNER.label, baseUrl: URL, model: MODEL, format: 'openai' } });
    expect(localRunOf({ kind: 'local', endpoint: URL, model: MODEL, agent: 'codex' }, [RUNNER], 'lucebox')?.runtime).toBe('codex');
    expect(localRunOf({ kind: 'factory', id: RUNNER.id }, [RUNNER], 'lucebox')?.target.baseUrl).toBe(URL);
    expect(runnerFormat('http://127.0.0.1:11434')).toBe('anthropic');
    // Not a local model: as before.
    expect(localRunOf({ kind: 'mine', agent: 'claude' }, [RUNNER], 'lucebox')).toBeUndefined();
  });

  it('refuses a local model no admin added (no address a member names)', () => {
    expect(() => localRunOf({ kind: 'local', endpoint: 'http://10.0.0.9:8080/v1', model: MODEL }, [RUNNER], 'lucebox')).toThrow(RunsWithWait);
    expect(() => localRunOf({ kind: 'local', endpoint: URL, model: 'other' }, [RUNNER], 'lucebox')).toThrow(/other isn’t running on lucebox now: qwen3\.8-flash-next is/);
    expect(() => localRunOf({ kind: 'local', endpoint: URL, model: 'other' }, [], 'lucebox')).toThrow(/isn’t one of lucebox’s local models/);
  });

  it('on the factory daemon: a kept local pick wins over the member’s own sign-in, and a factory with only a local runner runs on it', async () => {
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
    // Claude Code there has no login of its own.
    store.dispatch({ type: 'runtimes', runtimes: [{ id: 'claude', label: 'Claude', available: true, state: 'signed_out' }] });
    const ws = (id: string) => ({ id, name: id, path: `/p/${id}`, kind: 'chat', createdAt: 0, askedBy: { kind: 'member', id: A, name: 'Ada' } });
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws('chat-picked'), ws('chat-plain')] } as never] });
    const subs = new Subscriptions({ store, setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }), record: () => undefined, setRecord: () => undefined, card: () => undefined, status: async () => ({ state: 'ready', models: [] }), signIn: async () => true, signOut: async () => true, home: { env: subscriptionEnv, remove: removeSubscriptionHome } });
    const dir = path.join(root, '.beluga', 'factory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'runners.json'), JSON.stringify({ local: [{ id: RUNNER.id, endpoint: URL, model: MODEL }] }));
    let localRun: ((channel: string) => LocalRun | undefined) | undefined;
    const host = { attachFactoryQueue: () => undefined, yieldRun: () => false, dropWaiting: () => 0, attachLocalRuns: (of: typeof localRun) => void (localRun = of) };
    const runs = new FactoryRuns({ store, subscriptions: subs, host, dir, name: () => 'lucebox', command: () => undefined, spawn: () => ({}) as Live }).attach();
    // No Claude sign-in of anyone's there, only the local runner: member work runs on it.
    expect(localRun!('ws:chat-plain')?.target).toMatchObject({ baseUrl: URL, model: MODEL });
    // The member signs in to their own Claude there: work with no choice runs on it, a local pick still on the local model.
    await runs.signIns.addFor(A, 'claude', 'Ada');
    runs.keepRunsWith('chat-picked', { kind: 'local', endpoint: URL, model: MODEL });
    expect(localRun!('ws:chat-picked')).toMatchObject({ runtime: 'local', target: { baseUrl: URL, model: MODEL, format: 'openai' } });
    expect(localRun!('ws:chat-plain')).toBeUndefined();
    runs.stop();
    expect(localRun).toBeUndefined();
  });
});
