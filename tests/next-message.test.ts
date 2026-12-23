import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { suggestedNext, takesSuggestion } from '../packages/mac/src/chat/next-message.js';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import { waitFor } from './helpers.js';

/** The suggested next message (BLG-1799): who gets one, when it's an old one, and when the box shows it. */

const ME = 'me';
const CHAT = 'ws:tree';

function setup() {
  const store = new Store(initialState('room', 'auto'));
  const runs: AgentRunInput[] = [];
  const agent: AgentBackend = { run: async (input) => (runs.push(input), 'ok') };
  const host = new AgentHost({
    store,
    selfId: () => ME,
    send: ((body: { kind: string; requestId: string; requester: string; event: 'started'; text: string; channel: string }) => {
      if (body.kind === 'agent_event') store.dispatch({ type: 'agent_event', owner: ME, requestId: body.requestId, requester: body.requester, event: body.event, text: body.text, ts: 1, channel: body.channel });
      return true;
    }) as never,
    agent: () => agent,
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: { trustOf: () => 'full' } as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    workspaces: { place: () => ({ cwd: os.tmpdir(), additionalDirectories: [], autoEdit: false, askOnly: { project: 'api' }, onSession: () => undefined }), refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
  });
  let n = 0;
  /** A finished turn; `typed`: you sent it from a screen. */
  const turn = async (typed = true, channel = CHAT): Promise<AgentRunInput> => {
    const requestId = `r${++n}`;
    if (typed) host.markYours(requestId);
    await host.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt: 'hi', viaAgent: false, channel, urgent: false, plan: false });
    await waitFor(() => store.getState().log.some((l) => l.type === 'agent' && l.requestId === requestId && l.status === 'done'));
    return runs.at(-1)!;
  };
  return { store, turn, shown: (channel = CHAT) => store.getState().suggestions[channel] };
}

describe('asking for a suggestion', () => {
  it('after what you typed; not after what Beluga or an agent sent, on Full Autopilot, or with the setting off', async () => {
    const t = setup();
    expect((await t.turn()).onSuggestion).toBeDefined();
    expect((await t.turn(false)).onSuggestion).toBeUndefined();
    t.store.dispatch({ type: 'autopilot', channel: CHAT, on: true });
    expect((await t.turn()).onSuggestion).toBeUndefined();
    t.store.dispatch({ type: 'autopilot', channel: CHAT, on: false });
    t.store.dispatch({ type: 'prefs', prefs: { promptSuggestions: false } });
    expect((await t.turn()).onSuggestion).toBeUndefined();
  });
});

describe('a suggestion that came', () => {
  it('is for its own chat until the next turn there, and one that comes after that is dropped', async () => {
    const t = setup();
    const first = await t.turn();
    first.onSuggestion!('run the tests');
    expect(t.shown()).toBe('run the tests');
    await t.turn(true, 'ws:other');
    expect(t.shown('ws:other')).toBeUndefined();
    expect(t.shown()).toBe('run the tests');
    await t.turn();
    expect(t.shown()).toBeUndefined();
    first.onSuggestion!('an old one');
    expect(t.shown()).toBeUndefined();
  });
});

describe('the box', () => {
  const box = { suggestion: 'run the tests', buffer: '', working: false, plainBox: true, waiting: false };
  const tab = { key: 'Tab', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false };

  it('shows it only while empty and idle, and Tab alone takes it', () => {
    expect(suggestedNext(box)).toBe('run the tests');
    for (const not of [{ buffer: 'r' }, { working: true }, { plainBox: false }, { waiting: true }, { suggestion: undefined }]) expect(suggestedNext({ ...box, ...not })).toBeUndefined();
    expect(takesSuggestion(tab)).toBe(true);
    expect(takesSuggestion({ ...tab, shiftKey: true })).toBe(false);
  });
});
