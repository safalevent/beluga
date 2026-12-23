import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SelfControlDeps, selfControlFor } from '../src/core/chat-links/self-control.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState, prefsFrom } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { Settings } from '../src/shared/settings-schema.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

const MESSAGE = 'Can you look at why the webhook worker drops retries on Mondays?';
const QUICK = 'Can you look at why the webhook worker d';

let home: string;
let store: Store;
let manager: WorkspaceManager;
let ctl: WorkspaceController;
let asked: string[];
let toasts: string[];
/** The model's answers, held until the test gives them. */
let calls: Array<{ content: string; answer: (title: string | undefined) => void; fail: (err: Error) => void }>;
const titleChat = vi.fn((content: string) => new Promise<string | undefined>((answer, fail) => calls.push({ content, answer, fail })));

beforeEach(async () => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-auto-title-')));
  const files = new WorkspaceStore(home);
  files.saveConfig({ roots: [], projects: [], hidden: [] });
  manager = new WorkspaceManager(files);
  store = new Store(initialState('room', 'ask'));
  asked = [];
  toasts = [];
  calls = [];
  titleChat.mockClear();
  ctl = new WorkspaceController({
    manager,
    store,
    shares: new ShareService([]),
    selfId: () => 'me',
    toast: (t) => void toasts.push(t),
    intend: () => undefined,
    askClaude: (prompt) => void asked.push(prompt),
    titleChat,
  });
  await ctl.refresh();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const chat = () => store.getState().projects.find((p) => p.id === 'chats')!.workspaces[0]!;
/** Everything the answer set off has run (it only awaits promises that are settled). */
const settled = () => new Promise((resolve) => setImmediate(resolve));

it('is on by default, and off leaves the first message’s start as the name, with no call', async () => {
  // An older file saved its default (off) for everybody under the old key: that is nobody's choice.
  expect(prefsFrom(Settings.parse({ generateChatTitles: false })).nameChats).toBe(true);
  expect(prefsFrom(Settings.parse({ nameChats: false })).nameChats).toBe(false);

  store.dispatch({ type: 'prefs', prefs: { nameChats: false } });
  await ctl.startChat('chats', MESSAGE);
  expect(chat().name).toBe(QUICK);
  expect(titleChat).not.toHaveBeenCalled();
});

it('sends the first message at once, and the model’s title takes the quick one’s place as an automatic name', async () => {
  await ctl.startChat('chats', MESSAGE);
  expect(asked).toEqual([MESSAGE]);
  expect(chat().name).toBe(QUICK);
  expect(calls.map((c) => c.content)).toEqual([`User: ${MESSAGE}`]);

  calls[0]!.answer('Webhook retry drops');
  await vi.waitFor(() => expect(chat().name).toBe('Webhook retry drops'));
  expect(manager.find(chat().id)?.nameSetByUser).toBeUndefined();
});

it.each<[string, (id: string) => Promise<unknown>, string]>([
  ['you set', (id) => ctl.rename(id, 'My own title'), 'My own title'],
  ['the agent gave', (id) => ctl.renameByAgent(id, 'New subject'), 'New subject'],
  ['a plan gave', (id) => ctl.renameChat(id, 'Plan title'), 'Plan title'],
  ['you regenerated', async (id) => {
    store.dispatch({ type: 'chat', id: 'm1', from: 'me', byAgent: false, text: MESSAGE, channel: `ws:${id}`, ts: 1 });
    const regenerated = ctl.regenerateTitle(id);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[1]!.answer('Fresh title');
    await regenerated;
  }, 'Fresh title'],
])('keeps the title %s while the model was thinking', async (_who, retitle, kept) => {
  await ctl.startChat('chats', MESSAGE);
  await retitle(chat().id);
  calls[0]!.answer('Late title');
  await settled();
  expect(manager.find(chat().id)?.name).toBe(kept);
});

it.each<[string, (call: (typeof calls)[number]) => void]>([
  ['fails', (c) => c.fail(new Error('Model unavailable'))],
  ['gives nothing', (c) => c.answer(undefined)],
  ['gives no words', (c) => c.answer('---')],
])('keeps the quick title without a word when the model %s', async (_how, respond) => {
  await ctl.startChat('chats', MESSAGE);
  respond(calls[0]!);
  await settled();
  expect(manager.find(chat().id)?.name).toBe(QUICK);
  expect(toasts).toEqual([]);
});

describe('rename_chat', () => {
  /** The run's tool in a conversation, as the host gives it. */
  const renameIn = (id: string) =>
    selfControlFor(`ws:${id}`, { state: () => store.getState(), selfId: () => 'me', rename: (ws, name) => ctl.renameByAgent(ws, name) } as SelfControlDeps).rename;

  it('names the chat again and shows it before the projects are scanned', async () => {
    await ctl.startChat('chats', MESSAGE);
    vi.spyOn(manager, 'refresh').mockReturnValue(new Promise(() => undefined));
    await renameIn(chat().id)!('Database   migration plan');
    expect(chat().name).toBe('Database migration plan');
  });

  it('never replaces a name you typed', async () => {
    await ctl.startChat('chats', MESSAGE);
    await ctl.rename(chat().id, 'My own name');
    await expect(renameIn(chat().id)!('Database migration')).rejects.toThrow('My own name');
    expect(chat().name).toBe('My own name');
  });

  it('is not there with automatic names off, nor outside a chat', async () => {
    await ctl.startChat('chats', MESSAGE);
    expect(renameIn('gone')).toBeUndefined();
    store.dispatch({ type: 'prefs', prefs: { nameChats: false } });
    expect(renameIn(chat().id)).toBeUndefined();
  });
});
