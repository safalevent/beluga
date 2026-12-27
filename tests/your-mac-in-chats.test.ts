import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialScreen, reconcileScreen, viewFor } from '../src/client/screen.js';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { MacAssistant, type MovedChat } from '../src/core/assistant/assistant.js';
import { launchAssistant } from '../src/core/assistant/launch.js';
import { resolveChat } from '../src/core/chat-links/resolve.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { attachSentinel } from '../src/core/sentinel/registry.js';
import { Sentinels } from '../src/core/sentinel/sentinels.js';
import { loadSettings } from '../src/core/settings.js';
import { DeviceBook } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { RefTable } from '../src/companion/files.js';
import { type ViewContext, homeView, phoneChannel } from '../src/companion/views.js';
import { Store, initialState } from '../src/core/store.js';
import { generateIdentity } from '../src/net/crypto.js';
import { ASSISTANT_CHANNEL, assistantChannel, macChatTarget } from '../src/shared/assistant.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { waitFor } from './helpers.js';

/**
 * Your Mac in Chats (BLG-1862): every chat with no project can use the Mac's tools, and the chats an
 * older Beluga kept in Your Mac move into Chats, once, whatever the old setting said.
 */

const ME = 'me';
const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-mac-chats-'));

function make(dir = tmp()) {
  const store = new Store(initialState('room', 'auto'));
  store.dispatch({ type: 'identity', selfId: ME, isHost: true, home: '/Users/k' });
  const a = new MacAssistant({ store, dir, selfId: () => ME, system: pretendSystem(), tidy: false });
  return { a, store, dir };
}

const chat = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'chats', projectRoot: '', name: id, path: tmp(), kind: 'chat', createdAt: 1, external: false, ...over }) as Workspace;
const chatsProject = (workspaces: Workspace[]): Project => ({ id: 'chats', name: 'Chats', root: '', base: '', workspaces }) as Project;
const say = (store: Store, channel: string, id: string, text: string, ts = 1): void => store.dispatch({ type: 'chat', id, from: ME, text, ts, byAgent: false, channel });

/** A port that makes the plain chats, as the workspace manager would. */
function maker() {
  const made: MovedChat[] = [];
  const fn = async (c: MovedChat): Promise<string> => {
    made.push(c);
    return `chat-${made.length}`;
  };
  return { made, fn };
}

describe('the tools in a plain chat', () => {
  it('a chat with no project gets the Mac tools and a brief, and its screenshots go in its own folder', async () => {
    const { a, store } = make();
    const ws = chat('chat-a1');
    store.dispatch({ type: 'projects', projects: [chatsProject([ws])] });
    const got = a.forPlainChat('ws:chat-a1', ME);
    expect(got?.brief).toMatch(/chat with no project/);
    const shot = await got!.tools.screenshot();
    expect(shot.text).toMatch(/main display/);
    expect(readdirSync(path.join(ws.path, '.beluga', 'scratch', 'screens'))).toHaveLength(1);
    expect(existsSync(path.join(a.workDir, '.beluga', 'scratch', 'screens'))).toBe(false);
    a.stop();
  });

  it('a run there has the tools and the brief, in the chat’s own folder and session', async () => {
    const { a, store } = make();
    const ws = chat('chat-a1');
    store.dispatch({ type: 'projects', projects: [chatsProject([ws])] });
    const runs: AgentRunInput[] = [];
    const agent: AgentBackend = {
      async run(input) {
        runs.push(input);
        return 'done';
      },
    };
    const h = new AgentHost({
      store,
      selfId: () => ME,
      send: () => true,
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => false } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
      workspaces: { place: () => ({ cwd: ws.path, additionalDirectories: [], autoEdit: false, resume: 's1', onSession: () => undefined }), refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
      assistant: (channel, from) => a.forRun(channel, from),
      plainChatMac: (channel, from) => a.forPlainChat(channel, from),
    });
    await h.onAgentRequest(ME, { kind: 'agent_request', requestId: 'r1', prompt: 'screenshot please', viaAgent: false, channel: 'ws:chat-a1', urgent: false, plan: false });
    await waitFor(() => runs.length === 1);
    expect(runs[0]!.place).toMatchObject({ cwd: ws.path, resume: 's1', autoEdit: false });
    expect(runs[0]!.macTools?.screenshot).toBeTypeOf('function');
    expect(runs[0]!.macBrief).toMatch(/chat with no project/);
    a.stop();
  });

  it('only your own runs, and only plain chats', () => {
    const { a, store } = make();
    const project = { id: 'p1', name: 'api', root: '/r', base: 'main', workspaces: [chat('chat-p', { projectId: 'p1', projectRoot: '/r' })] } as unknown as Project;
    store.dispatch({ type: 'projects', projects: [chatsProject([chat('chat-a1'), chat('chat-ask', { askOnly: true }), chat('chat-th', { thread: { parent: 'x' } as never })]), project] });
    expect(a.forPlainChat('ws:chat-a1', 'bob')).toBeUndefined();
    expect(a.forPlainChat('ws:chat-p', ME)).toBeUndefined();
    expect(a.forPlainChat('ws:chat-ask', ME)).toBeUndefined();
    expect(a.forPlainChat('ws:chat-th', ME)).toBeUndefined();
    expect(a.forPlainChat('ws:nope', ME)).toBeUndefined();
    a.stop();
  });
});

describe('moving Your Mac’s chats into Chats', () => {
  function seeded() {
    const dir = tmp();
    const chats = path.join(dir, 'chats');
    for (const id of ['main', 'b2', 'c3', 'auto1']) mkdirSync(path.join(chats, id), { recursive: true });
    const item = (id: string, channel: string, text: string) => ({ id, type: 'chat', from: ME, text, ts: 5, byAgent: false, channel });
    writeFileSync(path.join(chats, 'main', 'history.json'), JSON.stringify([item('m1', 'mac:assistant', 'What is using my CPU?')]));
    writeFileSync(path.join(chats, 'main', 'state.json'), JSON.stringify({ sessionId: 'sess-main', runtime: 'claude' }));
    writeFileSync(path.join(chats, 'b2', 'history.json'), JSON.stringify([item('b1', 'mac:assistant:b2', 'Send me a screenshot')]));
    writeFileSync(path.join(chats, 'auto1', 'history.json'), JSON.stringify([item('s1', 'mac:assistant:auto1', 'a whale ran')]));
    // c3 never said anything.
    writeFileSync(
      path.join(dir, 'chats.json'),
      JSON.stringify({ chats: [{ id: 'main', createdAt: 1 }, { id: 'b2', createdAt: 2 }, { id: 'c3', createdAt: 3 }, { id: 'auto1', createdAt: 4, auto: true }], active: 'b2' }),
    );
    return dir;
  }

  it('each chat you had becomes a plain chat with its title, history and session; Beluga’s own stay; nothing is deleted', async () => {
    const dir = seeded();
    const { a, store } = make(dir);
    const m = maker();
    await a.moveToChats(m.fn);
    expect(m.made.map((c) => c.title)).toEqual(['What is using my CPU?', 'Send me a screenshot']);
    expect(m.made[0]).toMatchObject({ channel: ASSISTANT_CHANNEL, dir: a.workDir, sessionId: 'sess-main', runtime: 'claude' });
    expect(m.made[0]!.items.map((i) => i.id)).toEqual(['m1']);
    expect(m.made[1]!.sessionId).toBeUndefined();
    // Only Beluga's own chat is left as Your Mac's; the moved ones are named by where they went.
    const s = store.getState();
    expect(s.assistant.chats.map((c) => c.id)).toEqual(['auto1']);
    expect(s.assistant.moved).toEqual({ main: 'chat-1', b2: 'chat-2', c3: '' });
    expect(s.log.some((l) => l.channel === ASSISTANT_CHANNEL)).toBe(false);
    // The old files stay where they were.
    expect(existsSync(path.join(dir, 'chats', 'main', 'history.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'chats', 'main', 'state.json'))).toBe(true);
    a.stop();
  });

  it('runs once: a second start, or a second call, makes nothing new', async () => {
    const dir = seeded();
    const first = make(dir);
    const m = maker();
    await first.a.moveToChats(m.fn);
    await first.a.moveToChats(m.fn);
    first.a.stop();
    const again = make(dir);
    await again.a.moveToChats(m.fn);
    expect(m.made).toHaveLength(2);
    expect(again.store.getState().assistant.moved).toEqual({ main: 'chat-1', b2: 'chat-2', c3: '' });
    again.a.stop();
  });

  it('a chat that failed to move stays as it was, and moves next time', async () => {
    const dir = seeded();
    const { a, store } = make(dir);
    let calls = 0;
    await a.moveToChats(async () => {
      calls++;
      if (calls === 1) throw new Error('disk full');
      return 'chat-ok';
    });
    expect(store.getState().assistant.chats.map((c) => c.id)).toEqual(['main', 'auto1']);
    expect(store.getState().assistant.moved).toEqual({ b2: 'chat-ok', c3: '' });
    a.stop();
  });

  it('a new install has no chats of its own', () => {
    const { a, store } = make();
    expect(store.getState().assistant.chats).toEqual([]);
    a.stop();
  });

  it('deleting a chat that moved (an older phone still lists it) leaves its files and session to the plain chat', async () => {
    const dir = seeded();
    const { a } = make(dir);
    await a.moveToChats(maker().fn);
    await a.deleteChat('main');
    expect(existsSync(path.join(dir, 'chats', 'main', 'state.json'))).toBe(true);
    expect(a.chats().moved).toMatchObject({ main: 'chat-1' });
    a.stop();
  });
});

describe('the update, from an install that had the setting off', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('its chats are in Chats with title, history, session and folder, and what named them follows', async () => {
    const home = tmp();
    vi.stubEnv('BELUGA_HOME', home);
    // As an older Beluga left it: the setting saved off, one chat with its own folder, and a thread it started.
    writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ name: 'kay', yourMacInChats: false }));
    const mac = path.join(home, 'assistant');
    const work = path.join(mac, 'chat-work', 'b2');
    mkdirSync(path.join(mac, 'chats', 'b2'), { recursive: true });
    mkdirSync(work, { recursive: true });
    writeFileSync(path.join(work, 'notes.md'), 'kept');
    writeFileSync(path.join(mac, 'chats.json'), JSON.stringify({ chats: [{ id: 'b2', createdAt: 2, own: true }], active: 'b2' }));
    writeFileSync(path.join(mac, 'chats', 'b2', 'history.json'), JSON.stringify([{ id: 'b1', type: 'chat', from: ME, text: 'Send me a screenshot', ts: 5, byAgent: false, channel: 'mac:assistant:b2' }]));
    writeFileSync(path.join(mac, 'chats', 'b2', 'state.json'), JSON.stringify({ sessionId: 'sess-b2', runtime: 'claude' }));
    const files = new WorkspaceStore(path.join(home, 'workspaces'));
    files.saveRecords([
      { id: 'chat-th', projectRoot: '', name: 'A thread', path: tmp(), kind: 'chat', createdAt: 1, thread: { parent: 'mac:assistant:b2', parentTitle: 'Your Mac', root: 'mac:assistant:b2', depth: 1, task: 't', startedAt: 1, owed: [] }, askedFrom: { chat: 'mac:assistant:b2' } },
    ]);
    const settings = loadSettings();
    expect(settings.name).toBe('kay');
    expect(settings).not.toHaveProperty('yourMacInChats');

    const start = async () => {
      const manager = new WorkspaceManager(files);
      await manager.refresh();
      const store = new Store(initialState('room', 'auto'));
      store.dispatch({ type: 'identity', selfId: ME, isHost: true, home });
      store.dispatch({ type: 'prefs', prefs: settings });
      const publish = async (): Promise<void> => {
        await manager.refresh();
        store.dispatch({ type: 'projects', projects: manager.list });
        store.dispatch({ type: 'projects_loaded' });
      };
      const session = { selfId: ME, store, workspaces: { manager, refresh: publish }, host: {} };
      const followed: string[][] = [];
      attachSentinel(session, { chatMoved: (was: string, now: string) => followed.push([was, now]) } as never);
      const stop = launchAssistant({ session: session as never, store, demo: false });
      await publish();
      await waitFor(() => store.getState().assistant.chats.length === 0 && store.getState().projects.some((p) => p.workspaces.some((w) => w.name === 'Send me a screenshot')));
      return { manager, store, stop, followed };
    };

    const one = await start();
    const chats = one.manager.list.find((p) => p.id === 'chats')!.workspaces;
    const moved = chats.find((w) => w.name === 'Send me a screenshot')!;
    const channel = `ws:${moved.id}`;
    expect(moved).toMatchObject({ kind: 'chat', sessionId: 'sess-b2', path: realpathSync(work) });
    expect(existsSync(path.join(moved.path, 'notes.md'))).toBe(true);
    expect(one.manager.loadHistory<{ id: string; channel: string }>(moved.id)).toMatchObject([{ id: 'b1', channel }]);
    expect(one.manager.find('chat-th')).toMatchObject({ thread: { parent: channel, root: channel }, askedFrom: { chat: channel } });
    expect(one.followed).toEqual([['mac:assistant:b2', channel]]);
    // A link to the chat from before opens it where it is now.
    expect(resolveChat(one.store.getState(), { owner: ME, channel: 'mac:assistant:b2' })).toMatchObject({ title: 'Send me a screenshot', kind: 'chat', view: { kind: 'workspace', id: moved.id } });
    one.stop();

    // The next start moves nothing again.
    const two = await start();
    expect(two.manager.list.find((p) => p.id === 'chats')!.workspaces).toHaveLength(2);
    two.stop();
  });

  it('a schedule that wakes the chat wakes the plain chat', () => {
    const store = new Store(initialState('room', 'auto'));
    const pod = new Sentinels({ store, dir: null, selfId: () => ME, notify: () => undefined, tickMs: 0, wake: { refusal: () => undefined } as never });
    const made = pod.create({ name: 'Morning', trigger: { kind: 'manual' }, steps: [{ kind: 'chat', to: `${ME}/mac:assistant:b2`, text: 'What’s new?' }] } as never);
    pod.chatMoved('mac:assistant:b2', 'ws:chat-9');
    expect(pod.need(made.id).steps[0]).toMatchObject({ kind: 'chat', to: `${ME}/ws:chat-9` });
    pod.stopAll();
  });
});

describe('Your Mac’s own page', () => {
  const domain = (chats: { id: string; auto?: true }[], moved?: Record<string, string>) => ({ ...initialState('room', 'auto'), projects: [chatsProject([chat('chat-1')])], assistant: { chats: chats.map((c) => ({ ...c, channel: assistantChannel(c.id), createdAt: 1 })), active: chats[0]?.id ?? 'main', ...(moved ? { moved } : {}) } });

  it('stays itself while a whale works, and never turns into the whale’s chat', () => {
    const before = domain([{ id: 'auto1', auto: true }]);
    expect(viewFor({ kind: 'assistant' }, before)).toEqual({ kind: 'assistant' });
    const screen = { ...initialScreen, view: { kind: 'assistant' as const } };
    expect(reconcileScreen(before, domain([{ id: 'auto2', auto: true }]), screen).view).toEqual({ kind: 'assistant' });
  });

  it('a chat on screen that moves goes to its plain chat; one that is deleted, to the page', () => {
    const before = domain([{ id: 'b2' }]);
    const screen = { ...initialScreen, view: { kind: 'assistant' as const, chat: 'b2' } };
    expect(reconcileScreen(before, domain([], { b2: 'chat-1' }), screen).view).toEqual({ kind: 'workspace', id: 'chat-1', tab: 'chat' });
    expect(reconcileScreen(before, domain([]), screen).view).toEqual({ kind: 'assistant' });
  });
});

describe('where an old Your Mac channel goes', () => {
  const state = () => {
    const store = new Store(initialState('room', 'auto'));
    store.dispatch({ type: 'projects', projects: [chatsProject([chat('chat-old', { createdAt: 1 }), chat('chat-new', { createdAt: 2 }), chat('chat-gone', { archived: true, createdAt: 3 })])] });
    store.dispatch({ type: 'assistant_chats', assistant: { chats: [{ id: 'auto1', channel: 'mac:assistant:auto1', createdAt: 1, auto: true }], active: 'auto1', moved: { main: 'chat-old', b2: '' } } });
    return store;
  };

  it('a moved chat is its plain chat; a live one of Beluga’s stays; others go to the newest chat or a new one', () => {
    const store = state();
    say(store, 'ws:chat-old', 'x', 'later', 9);
    const s = store.getState();
    expect(macChatTarget(s, ASSISTANT_CHANNEL)).toBe('ws:chat-old');
    expect(macChatTarget(s, 'mac:assistant:auto1')).toBeUndefined();
    expect(macChatTarget(s, 'ws:chat-old')).toBeUndefined();
    // The phone's Ask your Mac goes on in the chat you used last; the Mac's own box starts a new one.
    expect(macChatTarget(s, assistantChannel('b2'), { newest: true })).toBe('ws:chat-old');
    expect(macChatTarget(s, assistantChannel('b2'))).toBe('new');
  });

  it('the phone: Your Mac’s topic reads as the chat it goes to, and Home still offers Ask your Mac', () => {
    const store = state();
    say(store, 'ws:chat-new', 'n1', 'hello', 3);
    const s = store.getState();
    expect(phoneChannel(s, ASSISTANT_CHANNEL)).toBe('ws:chat-old');
    expect(phoneChannel(s, 'mac:assistant:b2')).toBe('ws:chat-new');
    const ctx: ViewContext = { refs: new RefTable(() => 'ref00001'), mac: { name: 'Mac', version: '1' }, outputs: () => [] };
    expect(homeView(s, ctx).assistant).toMatchObject({ title: 'Your Mac' });
    expect(homeView(s, ctx).macChats ?? []).toEqual([]);
  });

  it('an older phone: Steer in Your Mac’s topic goes to the chat it shows, and Ask starts one when there is none', async () => {
    const store = state();
    const calls: Array<[string, readonly unknown[]]> = [];
    const dir = tmp();
    const host = new CompanionHost({
      identity: generateIdentity(),
      store,
      devices: new DeviceBook(path.join(dir, 'devices.json')),
      call: async (_client: string, method: string, args: readonly unknown[]) => {
        calls.push([method, args]);
        return { ok: true, value: method === 'workspaces.newChat' ? 'chat-made' : undefined };
      },
      macName: () => 'Mac',
      version: '1',
      thumbsDir: path.join(dir, 'thumbs'),
      uploadsDir: path.join(dir, 'uploads'),
    } as never);
    const link = { clientId: 'phone-1' } as never;
    await host.phoneCall(link, 'session.submit', ['go on', { channel: ASSISTANT_CHANNEL, urgent: true }]);
    expect(calls.at(-1)).toEqual(['session.submit', ['go on', { channel: 'ws:chat-old', urgent: true }]]);
    store.dispatch({ type: 'projects', projects: [chatsProject([])] });
    expect(await host.ask('phone-1', { target: { topic: 'conv:mac:assistant' }, text: 'Take a screenshot' })).toEqual({ topic: 'conv:ws:chat-made' });
    expect(calls.map(([m]) => m)).toEqual(['session.submit', 'workspaces.newChat', 'session.submit']);
    await host.stop();
  });
});
