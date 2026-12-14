import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { type BodyInput, type BodyOf, MAX_TREE_ENTRIES } from '../../protocol.js';
import { type ShareConfig, type ShareService, isDenied, resolveInShare } from '../shares.js';
import { moveToTrash, scanTree } from './fs-ops.js';
import { isSyncIgnored } from './plan.js';
import type { SyncAction, SyncEvent } from './sync-store.js';

export interface SyncHostDeps {
  readonly shares: ShareService;
  readonly selfId: () => string;
  readonly send: (body: BodyInput, opts?: { to?: string }) => boolean;
  readonly dispatch: (action: SyncAction) => void;
  readonly nameOf: (peerId: string) => string;
  /** Where removed files go (tests use their own). */
  readonly trash?: string;
  /** How long changes settle before friends are told (ms). */
  readonly settleMs?: number;
}

type Request = BodyOf<'fs_tree'> | BodyOf<'fs_put'> | BodyOf<'fs_op'>;
type Reply = BodyOf<'fs_tree_result'> | BodyOf<'fs_put_result'> | BodyOf<'fs_op_result'>;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 500);
const resultOf = (kind: Request['kind']): Reply['kind'] => (kind === 'fs_tree' ? 'fs_tree_result' : kind === 'fs_put' ? 'fs_put_result' : 'fs_op_result');

/**
 * The owner's side of synced folders (BLG-1313): answers a friend's listing of the whole folder,
 * takes the files they write and the folders they make or remove (removed ones go to the Trash),
 * and tells them when something changes here, so their copy catches up.
 */
export class SyncHost {
  private readonly watchers = new Map<string, { root: string; watcher: FSWatcher }>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;

  constructor(private readonly deps: SyncHostDeps) {}

  /** Watch each folder shared to sync (and stop watching the ones that aren't any more). */
  refresh(): void {
    if (this.stopped) return;
    const synced = this.deps.shares.configs.filter((c) => c.sync);
    for (const [name, w] of this.watchers) {
      if (synced.some((c) => c.name === name && c.root === w.root)) continue;
      void w.watcher.close();
      this.watchers.delete(name);
    }
    for (const c of synced) if (!this.watchers.has(c.name)) this.watchers.set(c.name, { root: c.root, watcher: this.watchShare(c) });
  }

  private watchShare(c: ShareConfig): FSWatcher {
    const ignored = (abs: string): boolean => {
      const rel = path.relative(c.root, abs).split(path.sep).join('/');
      return Boolean(rel) && !rel.startsWith('..') && (isSyncIgnored(path.basename(abs)) || isDenied(rel));
    };
    const w = watch(c.root, { ignoreInitial: true, ignorePermissionErrors: true, ignored, awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 } });
    w.on('error', () => undefined);
    const changed = (abs: string): void => this.changed(c.name, path.relative(c.root, abs).split(path.sep).join('/'));
    w.on('add', changed).on('change', changed).on('unlink', changed).on('addDir', changed).on('unlinkDir', changed);
    return w;
  }

  /** Something changed in a synced folder: once it settles, the people it's shared with hear of it. */
  changed(share: string, rel: string): void {
    clearTimeout(this.timers.get(share));
    this.timers.set(
      share,
      setTimeout(() => {
        this.timers.delete(share);
        const config = this.deps.shares.configs.find((c) => c.name === share);
        if (!config) return;
        const body = { kind: 'fs_changed' as const, share, path: rel };
        if (config.private) for (const to of config.allowed ?? []) this.deps.send(body, { to });
        else this.deps.send(body);
      }, this.deps.settleMs ?? 400),
    );
  }

  /** Answer a friend (or yourself): the reply goes back to `from`. */
  async serve(from: string, body: Request): Promise<void> {
    this.deps.send(await this.answer(from, body), { to: from });
  }

  /** The reply to one request (exported for tests: no network needed). */
  async answer(from: string, body: Request): Promise<Reply> {
    const self = this.deps.selfId();
    const fail = (error: string): Reply => ({ kind: resultOf(body.kind), reqId: body.reqId, ok: false, error }) as Reply;
    const { shares } = this.deps;
    if (!shares.canAccess(body.share, from, self)) return fail('That folder is not shared with you');
    if (body.kind !== 'fs_tree' && !shares.canSync(body.share, from, self)) return fail('That folder is shared read-only');
    try {
      if (body.kind === 'fs_tree') return await this.tree(from, body);
      if (body.kind === 'fs_put') return await this.put(from, body);
      return await this.op(from, body);
    } catch (err) {
      return fail(errorText(err));
    }
  }

  private async tree(from: string, body: BodyOf<'fs_tree'>): Promise<Reply> {
    const share = this.deps.shares.find(body.share);
    if (body.sync && from !== this.deps.selfId()) this.deps.dispatch({ type: 'sync_peer_seen', share: body.share, peerId: from, at: Date.now() });
    const { tree, truncated } = await scanTree(share.root, MAX_TREE_ENTRIES);
    const entries = [...tree].map(([p, st]) => ({ path: p, dir: st.dir, size: st.size, mtime: st.mtime }));
    return { kind: 'fs_tree_result', reqId: body.reqId, ok: true, entries, ...(truncated ? { truncated: true } : {}) };
  }

  /** Where a friend's write lands: inside the share, never a secret's name or one of Finder's files. */
  private target(shareName: string, rel: string): string {
    const clean = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean || clean.split('/').some((seg) => !seg || seg === '.' || isSyncIgnored(seg))) throw new Error('That name can’t be synced');
    return resolveInShare(this.deps.shares.find(shareName), clean);
  }

  private async put(from: string, body: BodyOf<'fs_put'>): Promise<Reply> {
    const abs = this.target(body.share, body.path);
    const data = Buffer.from(body.data, 'base64');
    if (createHash('sha256').update(data).digest('hex') !== body.sha) throw new Error('A piece arrived damaged');
    const part = `${abs}.beluga-part-${createHash('sha1').update(`${from}:${body.upload}`).digest('hex').slice(0, 12)}`;
    if (body.offset === 0) {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(part, data);
    } else {
      const have = await fs.stat(part).catch(() => undefined);
      if (have?.size !== body.offset) throw new Error('Transfer got out of sync');
      await fs.appendFile(part, data);
    }
    if (body.offset + data.length < body.total) return { kind: 'fs_put_result', reqId: body.reqId, ok: true };
    const existed = Boolean(await fs.stat(abs).catch(() => undefined));
    await fs.rename(part, abs);
    const st = await fs.stat(abs);
    this.event(from, body.share, existed ? 'changed' : 'added', body.path);
    return { kind: 'fs_put_result', reqId: body.reqId, ok: true, size: st.size, mtime: Math.round(st.mtimeMs) };
  }

  private async op(from: string, body: BodyOf<'fs_op'>): Promise<Reply> {
    const abs = this.target(body.share, body.path);
    if (body.op === 'mkdir') {
      await fs.mkdir(abs, { recursive: true });
      this.event(from, body.share, 'folder', body.path);
      return { kind: 'fs_op_result', reqId: body.reqId, ok: true, mtime: Math.round((await fs.stat(abs)).mtimeMs) };
    }
    if (await fs.lstat(abs).catch(() => undefined)) {
      await moveToTrash(abs, this.deps.trash);
      this.event(from, body.share, 'removed', body.path);
    }
    return { kind: 'fs_op_result', reqId: body.reqId, ok: true };
  }

  private event(from: string, share: string, what: SyncEvent['what'], p: string): void {
    const who = from === this.deps.selfId() ? 'You' : this.deps.nameOf(from);
    this.deps.dispatch({ type: 'sync_events', events: [{ id: randomUUID(), owner: this.deps.selfId(), share, ts: Date.now(), who, what, path: p, dir: 'in' }] });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await Promise.all([...this.watchers.values()].map((w) => w.watcher.close().catch(() => undefined)));
    this.watchers.clear();
  }
}
