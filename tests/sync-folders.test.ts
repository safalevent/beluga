import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BodyInput } from '../src/protocol.js';
import { ShareService } from '../src/core/shares.js';
import { FolderSync, type KnownFolder } from '../src/core/sync/service.js';
import type { SyncAction, SyncEvent, SyncLinkView } from '../src/core/sync/sync-store.js';
import { RoomFiles } from '../src/core/room-files.js';
import { Store, initialState } from '../src/core/store.js';

const OWNER = 'owner-peer';
const FRIEND = 'friend-peer';

/**
 * Two Macs in one process (BLG-1313): the owner shares a folder to sync, the friend links it to a
 * folder of theirs. Requests go straight from one's FolderSync to the other's host, as the network would.
 */
function pair(opts: { sync?: boolean; online?: () => boolean } = {}) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'beluga-sync-'));
  const ownerRoot = path.join(tmp, 'owner', 'Key and Board');
  const friendRoot = path.join(tmp, 'friend', 'Key and Board');
  const trash = path.join(tmp, 'trash');
  mkdirSync(ownerRoot, { recursive: true });
  const shares = new ShareService([{ name: 'Key_and_Board', root: ownerRoot, writable: false, private: true, allowed: [FRIEND], ...(opts.sync === false ? {} : { sync: true }) }]);
  const ownerStore = new Store(initialState('room', 'ask'));
  const ownerFiles = new RoomFiles({ store: ownerStore, selfId: () => OWNER, send: () => true, shares, toast: () => undefined, system: () => undefined });
  let ownerSync: FolderSync;
  // The owner answers fs_fetch (RoomFiles) and fs_tree / fs_put / fs_op (its sync host).
  const ask = async <T,>(to: string, body: BodyInput & { reqId: string }): Promise<T> => {
    if (to !== OWNER || !(opts.online?.() ?? true)) throw new Error('Peer did not respond in time');
    let reply: unknown;
    const capture = (b: BodyInput): boolean => ((reply = b), true);
    if (body.kind === 'fs_tree' || body.kind === 'fs_put' || body.kind === 'fs_op') reply = await ownerSync.host.answer(FRIEND, body as never);
    else {
      const files = new RoomFiles({ store: ownerStore, selfId: () => OWNER, send: capture, shares, toast: () => undefined, system: () => undefined });
      await files.serveFs(FRIEND, body as never);
    }
    const r = reply as { ok: boolean; error?: string };
    if (!r.ok) throw new Error(r.error ?? 'Request failed');
    return reply as T;
  };
  ownerSync = new FolderSync({ dispatch: (a: SyncAction) => ownerEvents.push(a), request: ask, send: () => true, shares, selfId: () => OWNER, selfName: () => 'Kayra', nameOf: () => 'Bran', folders: () => [], trash, watch: false, settleMs: 0 });
  const ownerEvents: SyncAction[] = [];
  const friendActions: SyncAction[] = [];
  const known: KnownFolder[] = [{ owner: OWNER, ownerName: 'Kayra', share: 'Key_and_Board', label: 'Key and Board', sync: opts.sync !== false }];
  const friendSync = new FolderSync({ dispatch: (a) => friendActions.push(a), request: ask, send: () => true, shares: new ShareService([]), selfId: () => FRIEND, selfName: () => 'Bran', nameOf: () => 'Kayra', folders: () => known, trash, watch: false, settleMs: 0 });
  void ownerFiles;
  const view = (): SyncLinkView | undefined => [...friendActions].reverse().find((a): a is Extract<SyncAction, { type: 'sync_links' }> => a.type === 'sync_links')?.links[0];
  const events = (): SyncEvent[] => friendActions.flatMap((a) => (a.type === 'sync_events' ? [...a.events] : []));
  return { tmp, ownerRoot, friendRoot, trash, ownerSync, friendSync, view, events, ownerEvents, run: () => friendSync.syncNow(OWNER, 'Key_and_Board') };
}

let ctx: ReturnType<typeof pair>;
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => !f.includes('.beluga-part')).sort() : []);

describe('synced folders (BLG-1313)', () => {
  beforeEach(() => {
    ctx = pair();
  });
  afterEach(async () => {
    await ctx.friendSync.stop();
    await ctx.ownerSync.stop();
    rmSync(ctx.tmp, { recursive: true, force: true });
  });

  it('brings the owner’s files down when linked, and sends the friend’s up', async () => {
    writeFileSync(path.join(ctx.ownerRoot, 'plan.md'), '# plan');
    mkdirSync(path.join(ctx.ownerRoot, 'art'));
    writeFileSync(path.join(ctx.ownerRoot, 'art', 'logo.svg'), '<svg/>');
    await ctx.friendSync.link(OWNER, 'Key_and_Board', ctx.friendRoot);
    await ctx.run();
    expect(files(ctx.friendRoot)).toEqual(['art', path.join('art', 'logo.svg'), 'plan.md']);
    expect(readFileSync(path.join(ctx.friendRoot, 'plan.md'), 'utf8')).toBe('# plan');
    expect(ctx.view()?.phase).toBe('synced');

    writeFileSync(path.join(ctx.friendRoot, 'notes.txt'), 'from Bran');
    await ctx.run();
    expect(readFileSync(path.join(ctx.ownerRoot, 'notes.txt'), 'utf8')).toBe('from Bran');
    expect(ctx.events().map((e) => `${e.dir} ${e.what} ${e.path}`)).toContain('out added notes.txt');
  });

  it('carries deletes both ways, into the Trash', async () => {
    writeFileSync(path.join(ctx.ownerRoot, 'a.txt'), 'a');
    writeFileSync(path.join(ctx.ownerRoot, 'b.txt'), 'b');
    await ctx.friendSync.link(OWNER, 'Key_and_Board', ctx.friendRoot);
    await ctx.run();
    rmSync(path.join(ctx.friendRoot, 'a.txt'));
    await ctx.run();
    expect(files(ctx.ownerRoot)).toEqual(['b.txt']);
    rmSync(path.join(ctx.ownerRoot, 'b.txt'));
    await ctx.run();
    expect(files(ctx.friendRoot)).toEqual([]);
    expect(readdirSync(ctx.trash).sort()).toEqual(['a.txt', 'b.txt']);
  });

  it('keeps both copies when a file changed on both Macs', async () => {
    writeFileSync(path.join(ctx.ownerRoot, 'doc.md'), 'v1');
    await ctx.friendSync.link(OWNER, 'Key_and_Board', ctx.friendRoot);
    await ctx.run();
    writeFileSync(path.join(ctx.ownerRoot, 'doc.md'), 'owner edit');
    writeFileSync(path.join(ctx.friendRoot, 'doc.md'), 'friend edit, longer');
    await ctx.run();
    expect(readFileSync(path.join(ctx.friendRoot, 'doc.md'), 'utf8')).toBe('owner edit');
    const copy = files(ctx.ownerRoot).find((f) => f.includes("Bran's conflict"));
    expect(copy).toBeDefined();
    expect(readFileSync(path.join(ctx.ownerRoot, copy!), 'utf8')).toBe('friend edit, longer');
    expect(files(ctx.friendRoot)).toContain(copy);
  });

  it('refuses to link a folder shared read-only, and refuses writes into one', async () => {
    const ro = pair({ sync: false });
    await expect(ro.friendSync.link(OWNER, 'Key_and_Board', ro.friendRoot)).rejects.toThrow(/read-only/);
    const reply = await ro.ownerSync.host.answer(FRIEND, { kind: 'fs_op', reqId: 'r1', share: 'Key_and_Board', path: 'x', op: 'mkdir' });
    expect(reply.ok).toBe(false);
    rmSync(ro.tmp, { recursive: true, force: true });
  });

  it('never writes a secret’s name or outside the folder', async () => {
    const put = (p: string) => ctx.ownerSync.host.answer(FRIEND, { kind: 'fs_op', reqId: 'r', share: 'Key_and_Board', path: p, op: 'mkdir' });
    expect((await put('../escape')).ok).toBe(false);
    expect((await put('.ssh')).ok).toBe(false);
    expect((await put('.DS_Store')).ok).toBe(false);
    expect(existsSync(path.join(ctx.ownerRoot, '..', 'escape'))).toBe(false);
  });

  it('waits while the owner’s Mac is offline, then catches up', async () => {
    let online = false;
    const off = pair({ online: () => online });
    writeFileSync(path.join(off.ownerRoot, 'later.txt'), 'hi');
    await off.friendSync.link(OWNER, 'Key_and_Board', off.friendRoot);
    await off.run();
    expect(off.view()?.phase).toBe('offline');
    expect(off.view()?.detail).toMatch(/Kayra’s Mac is offline/);
    online = true;
    await off.run();
    expect(off.view()?.phase).toBe('synced');
    expect(files(off.friendRoot)).toEqual(['later.txt']);
    await off.friendSync.stop();
    rmSync(off.tmp, { recursive: true, force: true });
  });

  it('won’t link your whole home folder', async () => {
    await expect(ctx.friendSync.link(OWNER, 'Key_and_Board', os.homedir())).rejects.toThrow(/whole home/);
  });

  it('adds files from this Mac into a friend’s synced folder', async () => {
    const src = path.join(ctx.tmp, 'src');
    mkdirSync(path.join(src, 'pics'), { recursive: true });
    writeFileSync(path.join(src, 'pics', 'a.png'), 'png');
    writeFileSync(path.join(src, 'readme.txt'), 'r');
    const sent = await ctx.friendSync.putInto(OWNER, 'Key_and_Board', '', [path.join(src, 'pics'), path.join(src, 'readme.txt')]);
    expect(sent).toBe(2);
    expect(files(ctx.ownerRoot)).toEqual(['pics', path.join('pics', 'a.png'), 'readme.txt']);
    await ctx.friendSync.removeRemote(OWNER, 'Key_and_Board', 'pics');
    expect(files(ctx.ownerRoot)).toEqual(['readme.txt']);
  });
});
