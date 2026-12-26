import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchTriage } from '../src/core/triage/launch.js';
import { NOT_HERE } from '../src/factory/access.js';
import { serveFactoryChats } from '../src/factory/chats-here.js';
import { FactorySaidNo } from '../src/factory/member-link.js';
import { FactoryLater, LATER_FILE, type LaterAsk, type LaterNews, type LaterPort } from '../src/machines/factory-later.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/** Settle, Archive and Delete on a factory that's away: they wait here, and go when it's back. */

const BOX = '0123456789abcdef';
const file = (): string => path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-later-')), LATER_FILE);
const ask = (id: string, change: LaterAsk['change'], seen = 100): LaterAsk => ({ id, change, seen, name: id, worktree: true });

interface There {
  readonly state?: string;
  readonly at?: number;
  readonly files?: number;
}

/** A factory with these chats; `fail` answers a call instead. */
function factoryWith(chats: Record<string, There>, fail: (method: string) => Error | undefined = () => undefined) {
  const did: string[] = [];
  const idOf = (args: readonly unknown[]): string => String(args.find((a) => typeof a === 'string' && a !== 'fid')).replace('ws:', '');
  const port: LaterPort = {
    fid: 'fid',
    name: 'lucebox',
    listsChats: () => Object.keys(chats).length > 0,
    call: async (method, args) => {
      const err = fail(method);
      if (err) throw err;
      if (method === 'factory.chats.list') return { chats: Object.entries(chats).map(([id, c]) => ({ channel: `ws:${id}`, kind: 'chat', state: c.state ?? 'idle', lastActivity: new Date(c.at ?? 100).toISOString(), canSend: true })) };
      const id = idOf(args);
      if (!chats[id]) throw new FactorySaidNo(NOT_HERE);
      if (method === 'factory.chats.read') return {};
      if (method === 'workspaces.deleteLoss') return { files: chats[id]!.files ?? 0, unpushed: 0 };
      did.push(`${method} ${id}`);
      return method.startsWith('workspaces.') ? true : undefined;
    },
  };
  return { port, did };
}

function later(at = file()) {
  const told: LaterNews[] = [];
  return { told, at, box: new FactoryLater(at, { changed: () => undefined, tell: (n) => void told.push(n), holdMs: 0 }) };
}

const waiting = (box: FactoryLater): string[] => box.list(BOX).flatMap((l) => (l.sent ? [] : [`${l.change} ${l.id}`]));

describe('what you do to a factory’s chats while it’s away', () => {
  it('waits across a restart, one change per chat: the later one, and nothing takes back a delete', () => {
    const { box, at } = later();
    box.add(BOX, ask('a', 'settle'));
    box.add(BOX, ask('b', 'delete'));
    box.add(BOX, ask('a', 'unsettle'));
    box.add(BOX, ask('b', 'settle'));
    box.add(BOX, ask('c', 'archive'));
    expect(box.cancel(BOX, 'c')).toBe(true);
    expect(waiting(later(at).box)).toEqual(['delete b', 'unsettle a']);
  });

  it('goes in order when it’s back; what is gone or archived there already is done', async () => {
    const { box, told } = later();
    for (const a of [ask('a', 'settle'), ask('gone', 'delete'), ask('put', 'archive'), ask('b', 'delete')]) box.add(BOX, a);
    const f = factoryWith({ a: {}, put: { state: 'archived' }, b: {} });
    await box.flush(BOX, f.port);
    expect(f.did).toEqual(['triage.settle a', 'workspaces.remove b']);
    expect([waiting(box), told]).toEqual([[], []]);
  });

  it('never touches a chat with news or at work, and archives instead of losing work; each is told', async () => {
    const { box, told } = later();
    for (const a of [ask('news', 'delete'), ask('busy', 'settle'), ask('dirty', 'delete')]) box.add(BOX, a);
    const f = factoryWith({ news: { at: 101 }, busy: { state: 'working' }, dirty: { files: 2 } });
    await box.flush(BOX, f.port);
    expect(f.did).toEqual(['workspaces.archive dirty']);
    expect(waiting(box)).toEqual([]);
    expect(told.map((n) => n.title)).toEqual(['Didn’t delete “news” on lucebox', 'Didn’t settle “busy” on lucebox', 'Archived “dirty” instead of deleting it']);
  });

  it('a lost link keeps them; the factory’s own no ends one and says why', async () => {
    const { box, told } = later();
    box.add(BOX, ask('a', 'settle'));
    box.add(BOX, ask('b', 'settle'));
    await box.flush(BOX, factoryWith({ a: {}, b: {} }, (m) => (m === 'triage.settle' ? new Error('The link dropped') : undefined)).port);
    expect(waiting(box)).toEqual(['settle a', 'settle b']);
    await box.flush(BOX, factoryWith({ a: {}, b: {} }, (m) => (m === 'triage.settle' ? new FactorySaidNo('Not yours') : undefined)).port);
    expect(waiting(box)).toEqual([]);
    expect(told.map((n) => n.body)).toEqual(['Not yours', 'Not yours']);
  });

  it('a factory that just started and lists no chats yet hasn’t deleted yours', async () => {
    const { box } = later();
    box.add(BOX, ask('a', 'delete'));
    await box.flush(BOX, factoryWith({}).port);
    expect(waiting(box)).toEqual(['delete a']);
  });
});

const net = useFactoryNet();

describe('on a real link', () => {
  it('a settle made while the factory is away reaches it when it’s back', async () => {
    const box = await net.install('build-box', { factory: true });
    const alice = await net.install('Alice');
    await alice.machines.joinFactory((await box.factory!.invite()).link);
    serveFactoryChats(box.session as never);
    const id = 'wt-aaaaaaaa-aaa';
    const chat = { id, name: 'Fix the login', kind: 'chat', askedBy: { kind: 'member', id: alice.identity.peerId, name: 'Alice' }, path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false };
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [chat] }] } as never);
    net.cleanup(launchTriage({ session: box.session as never, store: box.store, demo: true, factory: true }));
    const record = alice.machines.factories()[0]!;
    const machine = record.cert.device.slice(0, 16);
    const view = () => alice.store.getState().factories[0];
    const screen = await net.screenOn(alice, machine);
    await waitFor(() => view()?.online === true && view()!.items.some((i) => i.item.id === id) && screen.store.getDomain().projects.length > 0, 20_000);

    // Away: every link closes, and none opens.
    const real = alice.machines.openLink.bind(alice.machines);
    alice.machines.openLink = () => Promise.reject(new Error('away'));
    box.machines.closeLinks(Buffer.from(alice.machines.keys.device.publicKey).toString('hex'), 1001, 'gone');
    await waitFor(() => view()?.online === false, 20_000);
    // From its chat on screen: answered as done, and shown.
    await screen.call('triage.settle', `ws:${id}`);
    expect(view()?.later).toEqual([{ id, name: 'Fix the login', change: 'settle' }]);
    expect(box.store.getState().triage[`ws:${id}`]?.settled).toBeUndefined();

    alice.machines.openLink = real;
    alice.machines.networkChanged();
    await waitFor(() => box.store.getState().triage[`ws:${id}`]?.settled !== undefined, 30_000);
    await waitFor(() => (view()?.later ?? []).every((l) => l.sent), 10_000);
  }, 90_000);
});
