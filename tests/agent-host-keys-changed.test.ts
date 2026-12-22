import { describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput, FollowUp } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import { waitFor } from './helpers.js';

const ME = 'me';
const CHANNEL = 'ws:w1';

/** A chat whose run answered and stays open; `live`: it takes changed variables. */
async function openRun(live: boolean) {
  const store = new Store(initialState('room', 'auto'));
  const runs: AgentRunInput[] = [];
  const followed: FollowUp[] = [];
  let vars: Record<string, string> = {};
  const setKeys = (next: Record<string, string>): void => {
    vars = next;
    store.dispatch({ type: 'env_keys', keys: { global: [], projects: {}, worktrees: { w1: Object.keys(next) } } });
  };
  const agent: AgentBackend = {
    run(input) {
      runs.push(input);
      if (live) input.onLiveVars?.();
      input.onFollowUps?.((f) => (followed.push(f), true));
      return new Promise((_, reject) => input.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    },
  };
  const place = { cwd: '/tmp', additionalDirectories: [], autoEdit: true, onSession: () => undefined };
  const h = new AgentHost({
    store,
    selfId: () => ME,
    send: (() => true) as never,
    agent: () => agent,
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    workspaces: { place: () => place, inChannel: () => undefined, agentIn: () => undefined } as never,
    envFor: () => vars,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
  });
  const ask = (requestId: string, prompt: string): Promise<void> => h.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt, viaAgent: false, channel: CHANNEL, urgent: false, plan: false });
  setKeys({ OLD: 'secret-1' });
  await ask('r1', 'first');
  await waitFor(() => runs.length === 1);
  return { runs, followed, setKeys, ask };
}

/** A chat's key changed while its run is open (BLG-1737). */
describe('keys changed during an open run', () => {
  it('a run that takes them gets the message, the change and what it is called now', async () => {
    const t = await openRun(true);
    t.setKeys({ NEW: 'secret-1' });
    await t.ask('r2', 'read $NEW');
    expect(t.followed).toHaveLength(1);
    expect(t.followed[0]!.prompt).toContain('$OLD is now named $NEW');
    expect(t.followed[0]!.prompt).not.toContain('secret-1');
    expect(t.runs[0]!.varsChange?.().set).toEqual({ NEW: 'secret-1' });
  });

  it('a run that can’t never takes the message in; unchanged keys still join', async () => {
    const t = await openRun(false);
    await t.ask('r2', 'same keys');
    expect(t.followed).toHaveLength(1);
    t.setKeys({ OLD: 'secret-2' });
    await t.ask('r3', 'read it');
    expect(t.followed).toHaveLength(1);
  });
});
