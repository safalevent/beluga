import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHROME_DECLINED, CHROME_OFF, chromeGate, chromeOffByFlags } from '../src/agent/chrome.js';
import { claudeLaunch } from '../src/agent/runtime/claude/launch-args.js';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { ChromeAccessBook } from '../src/core/chrome-access.js';
import { HAND_MS, byYourHand, outsideYourHand, takeYourHand } from '../src/core/by-hand.js';
import { Store, initialState } from '../src/core/store.js';
import { waitFor } from './helpers.js';

/**
 * BLG-932: every Claude run gets Claude in Chrome. What you sent yourself uses it as usual; any
 * other run (a Sentinel firing, a friend, an external agent, a thread, a dialogue) asks you once
 * per request before its first Chrome step.
 */

const NAVIGATE = 'mcp__claude-in-chrome__navigate';
const CLICK = 'mcp__claude-in-chrome__computer';

describe('the Chrome gate of one run', () => {
  it('refuses every step on a run without Chrome', async () => {
    expect(await chromeGate(undefined)(NAVIGATE, {})).toEqual({ kind: 'deny', reason: CHROME_OFF });
  });

  it('asks once per request: a yes covers the later steps', async () => {
    const asked: string[] = [];
    const gate = chromeGate({ ask: async (tool) => (asked.push(tool), true) });
    expect(await gate(NAVIGATE, { url: 'https://github.com' })).toEqual({ kind: 'allow' });
    expect(await gate(CLICK, { action: 'left_click' })).toEqual({ kind: 'allow' });
    expect(asked).toEqual([NAVIGATE]);
  });

  it('after a no, refuses the rest of the request without asking again', async () => {
    let calls = 0;
    const gate = chromeGate({ ask: async () => (calls++, false) });
    expect(await gate(NAVIGATE, {})).toEqual({ kind: 'deny', reason: CHROME_DECLINED });
    expect(await gate(CLICK, {})).toEqual({ kind: 'deny', reason: CHROME_DECLINED });
    expect(calls).toBe(1);
  });

  it('takes a card that failed as a no', async () => {
    const gate = chromeGate({ ask: () => Promise.reject(new Error('gone')) });
    expect((await gate(NAVIGATE, {})).kind).toBe('deny');
  });
});

describe('the launch flag', () => {
  it('never connects a run without it, whatever your flags asked', () => {
    expect(claudeLaunch(['--chrome'], { plan: false, autoEdit: true, chrome: false }).extraArgs).toEqual({});
  });

  it('keeps your --no-chrome', () => {
    expect(claudeLaunch(['--no-chrome'], { plan: false, autoEdit: true, chrome: true }).extraArgs).toEqual({ 'no-chrome': null });
    expect(chromeOffByFlags(['--model', 'opus', '--no-chrome'])).toBe(true);
    expect(chromeOffByFlags(['--chrome'])).toBe(false);
    expect(chromeOffByFlags(undefined)).toBe(false);
  });
});

describe('what you sent yourself', () => {
  it('marks the one request carrying your words, once', () => {
    byYourHand('@claude  fix the\ntest', () => {
      expect(takeYourHand('fix the test')).toBe(true);
      expect(takeYourHand('fix the test')).toBe(false);
    });
  });

  it('never marks other words, a request outside your action, or one that comes too late', () => {
    byYourHand('fix the test', () => expect(takeYourHand('check the deploy')).toBe(false));
    expect(takeYourHand('fix the test')).toBe(false);
    const sent = Date.now();
    byYourHand('fix the test', () => expect(takeYourHand('fix the test', sent + HAND_MS + 1)).toBe(false), sent);
  });

  it('never reaches into a run', () => {
    byYourHand('fix the test', () => outsideYourHand(() => expect(takeYourHand('fix the test')).toBe(false)));
  });
});

const ME = 'me';
const CHANNEL = 'ws:tree';
const SENTINEL = 'ws:sentinel-run';

function setup(opts: { claudeArgs?: string[]; project?: boolean } = {}) {
  const store = new Store(initialState('room', 'auto'));
  if (opts.claudeArgs) store.dispatch({ type: 'prefs', prefs: { claudeArgs: opts.claudeArgs } });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-chrome-'));
  const runs: AgentRunInput[] = [];
  const agent: AgentBackend = {
    async run(input: AgentRunInput) {
      runs.push(input);
      return 'ok';
    },
  };
  const place = () => ({ cwd: dir, additionalDirectories: [], autoEdit: true, onSession: () => undefined });
  const list = opts.project ? [{ id: 'p1', name: 'shop', root: dir, base: 'main', workspaces: [{ id: 'tree', path: dir }] }] : [];
  const chromeAccess = new ChromeAccessBook(path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-chrome-access-')), 'chrome-access.json'));
  const host = new AgentHost({
    store,
    selfId: () => ME,
    send: () => true,
    agent: () => agent,
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    workspaces: { place, refreshWorkspace: async () => undefined, manager: { list } } as never,
    chromeAccess,
    sentinel: (channel) => ({ tools: {} as never, brief: 'watch', inRun: channel === SENTINEL }),
  });
  let n = 0;
  const ask = async (o: { typed?: boolean; channel?: string } = {}): Promise<AgentRunInput> => {
    const requestId = `r${++n}`;
    if (o.typed) host.markYours(requestId);
    const before = runs.length;
    await host.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt: 'look at my pull requests', viaAgent: false, channel: o.channel ?? CHANNEL, urgent: false, plan: false });
    await waitFor(() => runs.length > before);
    return runs.at(-1)!;
  };
  return { ask, store, host, chromeAccess, dir };
}

describe('Chrome on your agent’s runs', () => {
  it('one Beluga sent for you (a thread, a plan’s step, a follow-up) or a Sentinel run uses it as usual too', async () => {
    const { ask } = setup();
    for (const run of [await ask(), await ask({ channel: SENTINEL })]) {
      expect(run.chrome).toBeDefined();
      expect(run.chrome!.ask).toBeUndefined();
    }
  });

  it('a Chrome on another computer asks you on a card, every time; a Sentinel run can’t (BLG-1789)', async () => {
    const { ask, store, host } = setup();
    expect((await ask({ channel: SENTINEL })).chrome!.askElsewhere).toBeUndefined();
    const said = (await ask()).chrome!.askElsewhere!('"Mac mini"');
    await waitFor(() => store.getState().approvals.length > 0);
    const card = store.getState().approvals[0]!;
    expect(card).toMatchObject({ once: true });
    expect(card.detail).toContain('Mac mini');
    host.answerApproval('no', card.id);
    expect(await said).toBe(false);
  });
});
