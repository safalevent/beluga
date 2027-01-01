import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type NoticeEvent, Notifier, mutedNotice } from '../src/core/notify.js';
import { type DomainState, Store, initialState } from '../src/core/store.js';
import type { PendingQuestion } from '../src/core/collab-store.js';
import { TriageService } from '../src/core/triage/service.js';
import { mutedChat } from '../src/core/triage/facts.js';
import { unseenNeeds } from '../packages/mac/src/gateway/popup-model.js';
import { dockCount, projectTally, unreadEntries, workspaceSignal } from '../packages/mac/src/layout/attention-model.js';
import { freshNeeds, needsYou } from '../src/companion/needs-you.js';
import { ExternalService } from '../src/external/service.js';
import { Plugins } from '../src/plugins/plugins.js';
import { pluginChannel } from '../src/plugins/team/model.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** Mute (BLG-76): a chat's asks stay off the card above the box and quiet everywhere, until you unmute it. */

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const CH = 'ws:w1';

const ws = (id: string, more: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'p1', projectRoot: '/tmp/app', name: id, path: `/tmp/app-${id}`, kind: 'worktree', createdAt: NOW - HOUR, external: false, ...more }) as Workspace;
const project = (...workspaces: Workspace[]): Project => ({ id: 'p1', name: 'app', root: '/tmp/app', base: 'main', workspaces }) as Project;
const me = { peerId: 'me', name: 'rob' } as NonNullable<DomainState['self']>;
const question = (qid: string, channel = CH): PendingQuestion => ({ qid, requestId: qid, owner: 'me', channel, picked: {}, question: { kind: 'question', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] } });

let dir: string;
let file: string;
let services: TriageService[];

const makeStore = (on = false): Store => new Store({ ...initialState('room', 'ask', { chatCategories: on }), projects: [project(ws('w1'), ws('w2'))], self: me, selfId: 'me' });

function start(store: Store, notify: (e: NoticeEvent) => void = () => undefined): TriageService {
  const service = new TriageService({ store, file, notify, history: () => [], now: () => Date.now() });
  services.push(service);
  return service;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  dir = mkdtempSync(path.join(os.tmpdir(), 'mute-'));
  file = path.join(dir, 'triage.json');
  services = [];
});

afterEach(() => {
  for (const s of services) s.stop();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe('the service', () => {
  it('mutes and unmutes with the categories off, and the mute is saved for the next start', () => {
    const store = makeStore(false);
    start(store).mute(CH);
    expect(mutedChat(store.getState(), CH)).toBe(true);
    expect(mutedChat(store.getState(), 'ws:w2')).toBe(false);
    services.pop()!.stop();
    expect(JSON.parse(readFileSync(file, 'utf8')).chats[CH].muted).toEqual({ at: NOW });
    const again = makeStore(false);
    start(again);
    expect(mutedChat(again.getState(), CH)).toBe(true);
    services.at(-1)!.unmute(CH);
    expect(mutedChat(again.getState(), CH)).toBe(false);
  });
});

describe('quiet everywhere', () => {

  it('no corner pop-up and no phone push for a muted chat; the other chat still asks', () => {
    const store = makeStore();
    start(store).mute(CH);
    store.dispatch({ type: 'question_add', question: question('q1') });
    store.dispatch({ type: 'question_add', question: question('q2', 'ws:w2') });
    const st = store.getState();
    const seen = new Set<string>();
    expect(unseenNeeds(st, { quiet: false }, seen).map((n) => n.channel)).toEqual(['ws:w2']);
    const phone = freshNeeds(st, new Set());
    expect(phone.fresh.map((n) => n.topic)).toEqual(['conv:ws:w2']);
    // Still in the phone's Needs You, to answer there.
    expect(needsYou(st)).toHaveLength(2);
    // Unmute replays nothing: what was asked meanwhile is not news.
    services.at(-1)!.unmute(CH);
    const after = store.getState();
    expect(unseenNeeds(after, { quiet: false }, seen).map((n) => n.channel)).toEqual(['ws:w2']);
    expect(freshNeeds(after, phone.seen).fresh).toEqual([]);
  });

  it('a muted external agent: its news is quiet and out of Unread until the time, seven days ahead at most, also after a restart; what needs you still rings', () => {
    const store = makeStore();
    const open = () => new ExternalService({ configFile: path.join(dir, 'c.json'), grantFile: path.join(dir, 'g.json'), auditFile: path.join(dir, 'a.jsonl'), port: 0, onMutes: (mutes) => store.dispatch({ type: 'agent_mutes', mutes }) });
    const service = open();
    const { grant } = service.grants.create({ name: 'GrokBot', clientId: 'c', redirectHost: 'localhost', route: 'local', level: 'full', projects: 'all', expiresAt: NOW + 30 * 24 * HOUR });
    store.dispatch({ type: 'projects', projects: [project(ws('w1', { startedByAgent: { id: grant.id, name: grant.name } }), ws('w2'))] });
    const rings = () => [CH, 'ws:w2'].filter((channel) => !mutedNotice(store.getState(), { kind: 'done', channel }));
    const app = () => ({ ...store.getState(), unread: { [CH]: 3, 'ws:w2': 1 } }) as unknown as Parameters<typeof dockCount>[0];
    const unread = () => unreadEntries(app()).map((e) => e.channel).sort();

    expect(() => service.setMuted(grant.id, NOW + 7 * 24 * HOUR + 2 * HOUR)).toThrow('7 days');
    expect(() => service.setMuted(grant.id, NOW)).toThrow();
    expect(rings()).toHaveLength(2);
    expect(unread()).toEqual([CH, 'ws:w2']);

    service.setMuted(grant.id, NOW + HOUR);
    expect(rings()).toEqual(['ws:w2']);
    // Only its own row still counts: not Unread, its project or the Dock.
    expect(unread()).toEqual(['ws:w2']);
    expect(projectTally(app(), store.getState().projects[0]!).unread).toBe(1);
    expect(dockCount(app())).toBe(1);
    expect(workspaceSignal(app(), store.getState().projects[0]!.workspaces[0]!).unread).toBe(3);

    // With its chat on screen too: no message over it, and the inbox keeps it.
    const said = vi.fn();
    const notifier = new Notifier({ store, desktop: said, toast: said, burstMs: 0 });
    store.dispatch({ type: 'attention', attention: { ...store.getState().attention, front: true, visible: [CH] } });
    notifier.notify({ kind: 'problems', title: 'Setup failed', body: '', channel: CH });
    expect(store.getState().inbox[0]).toMatchObject({ title: 'Setup failed', read: true });
    // Away from it, as silent.
    store.dispatch({ type: 'attention', attention: { ...store.getState().attention, front: false, visible: [] } });
    notifier.notify({ kind: 'done', title: 'Finished', body: '', channel: CH });
    expect(store.getState().inbox[0]).toMatchObject({ title: 'Finished', read: true });
    vi.advanceTimersByTime(5000);
    expect(said).not.toHaveBeenCalled();
    // It asks: that raises as ever, everywhere.
    store.dispatch({ type: 'question_add', question: question('q1') });
    vi.advanceTimersByTime(5000);
    notifier.stop();
    expect(said).toHaveBeenCalledTimes(1);
    expect(store.getState().inbox[0]).toMatchObject({ kind: 'needsYou', read: false });
    expect(unread()).toEqual([CH, 'ws:w2']);
    expect(unseenNeeds(store.getState(), { quiet: false }, new Set()).map((n) => n.channel)).toEqual([CH]);
    expect(freshNeeds(store.getState(), new Set()).fresh.map((n) => n.topic)).toEqual([`conv:${CH}`]);

    void service.stop();
    store.dispatch({ type: 'agent_mutes', mutes: {} });
    const again = open();
    expect(rings()).toEqual(['ws:w2']);
    // Its time ends: every screen hears it, with nothing else going on.
    vi.advanceTimersByTime(HOUR);
    expect(store.getState().agentMutes).toEqual({});
    expect(rings()).toHaveLength(2);

    again.setMuted(grant.id, Date.now() + HOUR);
    again.setMuted(grant.id, undefined);
    expect(rings()).toHaveLength(2);
  });

  it('a muted plugin: the news of its chats and its own notifications are quiet until the time, also after a restart; another plugin still rings', async () => {
    const store = makeStore();
    store.dispatch({ type: 'projects', projects: [project(ws('w1', { startedByAgent: { id: 'plugin:cards', name: 'Cards' } }), ws('w2'))] });
    const folder = path.join(dir, 'cards');
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'beluga-plugin.json'), JSON.stringify({ id: 'cards', name: 'Cards' }));
    const open = async () => {
      const plugins = new Plugins({ home: path.join(dir, 'plugins'), mine: path.join(dir, 'mine'), show: () => undefined, project: () => undefined });
      await plugins.start();
      const service = new ExternalService({ configFile: path.join(dir, 'c.json'), grantFile: path.join(dir, 'g.json'), auditFile: path.join(dir, 'a.jsonl'), port: 0, plugins: () => plugins, onMutes: (mutes) => store.dispatch({ type: 'agent_mutes', mutes }) });
      return { plugins, service };
    };
    const own = pluginChannel({ plugin: 'cards' });
    const all = [CH, own, pluginChannel({ plugin: 'cards-2' }), 'ws:w2'];
    const rings = () => all.filter((channel) => !mutedNotice(store.getState(), { kind: 'people', channel }));
    const { plugins, service } = await open();
    await plugins.add(folder);

    expect(service.setMuted('plugin:nope', NOW + HOUR)).toBe(false);
    expect(rings()).toEqual(all);
    expect(service.setMuted('plugin:cards', NOW + HOUR)).toBe(true);
    expect(rings()).toEqual(all.slice(2));

    // Its own notification waits in the inbox, read.
    const said = vi.fn();
    const notifier = new Notifier({ store, desktop: said, toast: said, burstMs: 0 });
    notifier.notify({ kind: 'people', title: 'The build is ready', body: 'Cards', channel: own });
    vi.advanceTimersByTime(5000);
    notifier.stop();
    expect(said).not.toHaveBeenCalled();
    expect(store.getState().inbox[0]).toMatchObject({ title: 'The build is ready', read: true });

    void service.stop();
    plugins.stop();
    store.dispatch({ type: 'agent_mutes', mutes: {} });
    const again = await open();
    expect(rings()).toEqual(all.slice(2));
    vi.advanceTimersByTime(HOUR);
    expect(rings()).toEqual(all);

    again.service.setMuted('plugin:cards', Date.now() + HOUR);
    again.service.setMuted('plugin:cards', undefined);
    expect(rings()).toEqual(all);
    void again.service.stop();
    again.plugins.stop();
  });
});
