import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { MacAssistant } from '../src/core/assistant/assistant.js';
import { AgentHost } from '../src/core/agent-host.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { isSecretPath } from '../src/core/shares.js';
import { Body } from '../src/protocol.js';
import { Store, initialState } from '../src/core/store.js';
import { ASSISTANT_CHANNEL, assistantChannel } from '../src/shared/assistant.js';
import { waitFor } from './helpers.js';

/**
 * "Your Mac" (BLG-47, core/assistant): one conversation for the whole Mac. Its Claude runs in its
 * own folder with its own session, gets its tools (a screenshot that becomes an output, device
 * info, starting work), and what it says is kept across restarts.
 */

const ME = 'me';
const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-assistant-'));

function assistant(store = new Store(initialState('room', 'auto')), dir = tmp(), extra: Partial<ConstructorParameters<typeof MacAssistant>[0]> = {}) {
  const sys = pretendSystem();
  const a = new MacAssistant({ store, dir, selfId: () => ME, system: sys, ...extra });
  return { a, store, dir, sys };
}

afterEach(() => vi.unstubAllEnvs());

describe('Your Mac’s tools', () => {
  it('device info is the gateway’s summary (no serial number)', async () => {
    const { a } = assistant();
    const info = await a.tools().deviceInfo();
    expect(info).toMatch(/MacBook Pro · Apple M4 Pro/);
    expect(info).not.toMatch(/C02SECRET/);
  });

  it('archives a worktree by id or name, never a main folder or chat, and asks before stopping a working Claude (BLG-565)', async () => {
    const store = new Store(initialState('room', 'auto'));
    const ws = (id: string, name: string, kind: string, more: object = {}) => ({ id, projectId: 'p1', projectRoot: '/Users/k/beluga', name, path: `/x/${id}`, kind, createdAt: 1, external: false, ...more });
    store.dispatch({
      type: 'projects',
      projects: [{ id: 'p1', name: 'beluga', root: '/Users/k/beluga', base: 'main', workspaces: [ws('main-1', 'beluga', 'main'), ws('wt-1', 'login', 'worktree'), ws('wt-2', 'busy', 'worktree'), ws('wt-3', 'old', 'worktree', { archived: true })] }],
    } as never);
    store.dispatch({ type: 'agent_event', owner: ME, requestId: 'r1', requester: ME, event: 'started', text: '', ts: 1, channel: 'ws:wt-2', itemId: 'i1' });
    const archived: string[] = [];
    const { a } = assistant(store, tmp(), { archiveWorktree: async (id) => (archived.push(id), id !== 'wt-fail') });
    const tools = a.tools();
    expect(await tools.archiveWorktree({ worktree: 'wt-1' })).toMatch(/Archived the worktree "login" in beluga.*restored/);
    expect(await tools.archiveWorktree({ worktree: 'LOGIN' })).toMatch(/"login"/);
    await expect(tools.archiveWorktree({ worktree: 'main-1' })).rejects.toThrow(/main folder of beluga/);
    await expect(tools.archiveWorktree({ worktree: 'wt-3' })).rejects.toThrow(/already archived/);
    await expect(tools.archiveWorktree({ worktree: 'nope' })).rejects.toThrow(/no worktree nope.*list_work/);
    await expect(tools.archiveWorktree({ worktree: 'wt-2' })).rejects.toThrow(/still working.*ask the owner/);
    expect(archived).toEqual(['wt-1', 'wt-1']);
    expect(await tools.archiveWorktree({ worktree: 'wt-2', confirmed: true })).toMatch(/"busy"/);
    expect(archived).toEqual(['wt-1', 'wt-1', 'wt-2']);
    // Without the app it says so, and nothing is archived.
    await expect(assistant(store).a.tools().archiveWorktree({ worktree: 'wt-1' })).rejects.toThrow(/needs the Beluga app/);
  });
});

describe('Your Mac’s folder', () => {
  it('its work folder may go to the phone; its session and history stay secret', () => {
    vi.stubEnv('BELUGA_HOME', '/Users/k/.beluga');
    expect(isSecretPath('/Users/k/.beluga/assistant/work/.beluga/scratch/screens/screen.png')).toBe(false);
    expect(isSecretPath('/Users/k/.beluga/assistant/work/report.md')).toBe(false);
    // Each chat's own work folder too; its session and history beside it stay secret.
    expect(isSecretPath('/Users/k/.beluga/assistant/chat-work/ab12cd34ef/.beluga/scratch/report.md')).toBe(false);
    expect(isSecretPath('/Users/k/.beluga/assistant/chats/ab12cd34ef/state.json')).toBe(true);
    expect(isSecretPath('/Users/k/.beluga/assistant/state.json')).toBe(true);
    expect(isSecretPath('/Users/k/.beluga/assistant/history.json')).toBe(true);
    expect(isSecretPath('/Users/k/.beluga/settings.json')).toBe(true);
    // Credentials are secret wherever they are.
    expect(isSecretPath('/Users/k/.beluga/assistant/work/.env')).toBe(true);
  });
});

describe('a run in Your Mac', () => {
  // Your messages to your own Claude are parsed on the way (session's loopback): a channel the
  // protocol refused meant the phone's and the Mac's messages here never reached Claude.
  it('its messages, requests and events are valid bodies', () => {
    const channel = ASSISTANT_CHANNEL;
    const parsed = (b: object) => (Body.parse(b) as { channel?: string }).channel;
    expect(parsed({ kind: 'agent_request', requestId: 'r0', prompt: 'hi', channel })).toBe(channel);
    expect(parsed({ kind: 'agent_event', requestId: 'r0', requester: ME, event: 'started', text: '', channel })).toBe(channel);
    expect(parsed({ kind: 'chat', text: 'hi', channel })).toBe(channel);
    expect(() => Body.parse({ kind: 'chat', text: 'hi', channel: 'mac:other' })).toThrow();
  });

  function host(mac: MacAssistant | undefined, store: Store) {
    const runs: AgentRunInput[] = [];
    const sent: Array<{ event?: string; text?: string }> = [];
    const agent: AgentBackend = {
      async run(input) {
        runs.push(input);
        return 'done';
      },
    };
    const h = new AgentHost({
      store,
      selfId: () => ME,
      send: (body) => {
        sent.push(body as never);
        return true;
      },
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => false } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
      workspaces: { place: () => undefined, refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
      ...(mac ? { assistant: (channel: string, from: string) => mac.forRun(channel, from) ?? mac.forChat(channel, from) } : {}),
    });
    return { h, runs, sent };
  }

  it('runs in its own folder with its tools and brief, as your own Claude', async () => {
    const { a, store } = assistant();
    const { h, runs } = host(a, store);
    const id = a.newChat({ auto: true });
    await h.onAgentRequest(ME, { kind: 'agent_request', requestId: 'r1', prompt: 'screenshot please', viaAgent: false, channel: assistantChannel(id), urgent: false, plan: false });
    await waitFor(() => runs.length === 1);
    expect(runs[0]!.place?.cwd).toBe(a.dirOf(id));
    expect(runs[0]!.place?.cwd).not.toBe(a.workDir);
    expect(runs[0]!.place?.askOnly).toBeUndefined();
    expect(runs[0]!.macTools?.screenshot).toBeTypeOf('function');
    expect(runs[0]!.macBrief).toMatch(/Your Mac/);
    expect(runs[0]!.scope).toBe('full');
  });

  it('nobody else can ask it', async () => {
    const { a, store } = assistant();
    const { h, runs } = host(a, store);
    await h.onAgentRequest('bob', { kind: 'agent_request', requestId: 'r2', prompt: 'hi', viaAgent: false, channel: ASSISTANT_CHANNEL, urgent: false, plan: false });
    await new Promise((r) => setTimeout(r, 30));
    expect(runs).toHaveLength(0);
    expect(a.forRun(ASSISTANT_CHANNEL, 'bob')).toBeUndefined();
  });

  it('your own ask in a friends’ chat is a real turn in its folder, with its tools, and its answer comes back (BLG-207)', async () => {
    const { a, store } = assistant();
    const { h, runs } = host(a, store);
    const channel = 'dm:bob-peer-0000000000000000000000001';
    const answer = await h.runChat(channel, 'ask bob for the log');
    expect(answer).toBe('done');
    expect(runs[0]).toMatchObject({ channel, scope: 'full', prompt: 'ask bob for the log' });
    expect(runs[0]!.place?.cwd).toBe(a.workDir);
    expect(runs[0]!.place?.resume).toBeUndefined();
    expect(runs[0]!.macBrief).toMatch(/Beluga chat with friends/);
    expect(Body.parse({ kind: 'agent_event', requestId: 'r0', requester: ME, event: 'done', text: '', channel })).toMatchObject({ channel });
    // Nobody else gets a turn with tools there.
    expect(a.forChat(channel, 'bob')).toBeUndefined();
    expect(a.forChat('ws:abc', ME)).toBeUndefined();
  });
});
