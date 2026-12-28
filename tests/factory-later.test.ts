import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOT_HERE } from '../src/factory/access.js';
import { FactorySaidNo } from '../src/factory/member-link.js';
import { FactoryLater, LATER_FILE, type LaterAsk, type LaterNews, type LaterPort } from '../src/machines/factory-later.js';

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
