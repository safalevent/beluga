import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { type BodyInput, type BodyOf, CHUNK_BYTES, MAX_TREE_ENTRIES } from '../../protocol.js';
import { isDenied } from '../shares.js';
import { moveToTrash, scanTree } from './fs-ops.js';
import { type Base, type BaseEntry, MOVING, type Stat, type Step, conflictName, isSyncIgnored, planSync } from './plan.js';
import type { SyncEvent, SyncLinkView, SyncPhase } from './sync-store.js';

/** A friend's folder linked to a folder on this Mac, as it's saved. */
export interface LinkRecord {
  readonly owner: string;
  readonly ownerName: string;
  readonly share: string;
  readonly label: string;
  readonly localRoot: string;
  readonly paused?: boolean;
}

export type Requester = <T>(to: string, body: BodyInput & { reqId: string }) => Promise<T>;

export interface SyncLinkDeps {
  readonly request: Requester;
  /** Your name, for a conflict copy ("notes (Kayra's conflict …).md"). */
  readonly selfName: () => string;
  /** The link's state changed (the view shows it). */
  readonly changed: () => void;
  readonly events: (events: readonly SyncEvent[]) => void;
  readonly saveBase: (base: Base) => void;
  /** Where removed files go (tests use their own). */
  readonly trash?: string;
  /** How long changes here settle before a run (ms). */
  readonly settleMs?: number;
  /** Watch the folder on this Mac (tests run by hand). */
  readonly watchLocal?: boolean;
  /** How often to look again on its own, and while their Mac is away (ms). */
  readonly recheckMs?: number;
  readonly offlineRetryMs?: number;
}

/** The other Mac isn't there: wait and try again, nothing is wrong. */
const OFFLINE = /did not respond|not connected|session closed|offline|unreachable/i;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A path a friend's listing may name: inside the folder, no secrets, none of Finder's files. */
export function safeRel(p: string): boolean {
  if (!p || p.startsWith('/') || p.includes('\\') || /^[A-Za-z]:/.test(p)) return false;
  const segs = p.split('/');
  return segs.every((s) => s && s !== '.' && s !== '..' && !isSyncIgnored(s)) && !isDenied(p);
}

/**
 * One friend's synced folder kept in step with a folder here (BLG-1313). Each run lists both sides,
 * plans with the base (how both were when they last matched), and carries out the steps one by one,
 * saving the base as it goes, so a run cut short (a Mac went offline) picks up where it stopped.
 */
export class SyncLink {
  private base: Map<string, BaseEntry>;
  private phase: SyncPhase;
  private detail?: string;
  private lastSynced?: number;
  private pending = 0;
  private files?: number;
  private truncated = false;
  private watcher?: FSWatcher;
  private settle?: NodeJS.Timeout;
  private recheck?: NodeJS.Timeout;
  private running?: Promise<void>;
  private again = false;
  private stopped = false;

  constructor(
    public record: LinkRecord,
    base: Base,
    private readonly deps: SyncLinkDeps,
  ) {
    this.base = new Map(base);
    this.phase = record.paused ? 'paused' : 'syncing';
  }

  get key(): string {
    return `${this.record.owner}/${this.record.share}`;
  }

  view(): SyncLinkView {
    const r = this.record;
    return {
      owner: r.owner,
      ownerName: r.ownerName,
      share: r.share,
      label: r.label,
      localRoot: r.localRoot,
      phase: this.phase,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.lastSynced ? { lastSynced: this.lastSynced } : {}),
      ...(this.pending ? { pending: this.pending } : {}),
      ...(this.files !== undefined ? { files: this.files } : {}),
      ...(this.truncated ? { truncated: true } : {}),
    };
  }

  start(): void {
    if (this.deps.watchLocal !== false) this.watchLocal();
    this.schedule(0);
  }

  private watchLocal(): void {
    const root = this.record.localRoot;
    const ignored = (abs: string): boolean => {
      const rel = path.relative(root, abs).split(path.sep).join('/');
      return Boolean(rel) && !rel.startsWith('..') && (isSyncIgnored(path.basename(abs)) || isDenied(rel));
    };
    this.watcher = watch(root, { ignoreInitial: true, ignorePermissionErrors: true, ignored, awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 60 } });
    this.watcher.on('error', () => undefined);
    this.watcher.on('all', () => this.schedule());
  }

  /** Run soon (changes come in bursts: one run for all of them). */
  schedule(delay = this.deps.settleMs ?? 700): void {
    if (this.stopped || this.record.paused) return;
    clearTimeout(this.settle);
    this.settle = setTimeout(() => void this.run(), delay);
  }

  setPaused(paused: boolean): void {
    this.record = { ...this.record, paused };
    this.phase = paused ? 'paused' : 'syncing';
    this.detail = undefined;
    this.deps.changed();
    if (paused) clearTimeout(this.settle);
    else this.schedule(0);
  }

  /** One run at a time; asked again meanwhile, it runs once more after. */
  run(): Promise<void> {
    if (this.stopped || this.record.paused) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.once();
      } while (this.again && !this.stopped && !this.record.paused);
    })().finally(() => {
      this.running = undefined;
      this.later();
    });
    return this.running;
  }

  /** Look again on its own after a while (sooner while their Mac is away). */
  private later(): void {
    clearTimeout(this.recheck);
    if (this.stopped || this.record.paused) return;
    const ms = this.phase === 'offline' ? (this.deps.offlineRetryMs ?? 30_000) : (this.deps.recheckMs ?? 120_000);
    this.recheck = setTimeout(() => void this.run(), ms);
    this.recheck.unref?.();
  }

  private set(phase: SyncPhase, detail?: string): void {
    this.phase = phase;
    this.detail = detail;
    this.deps.changed();
  }

  private async once(): Promise<void> {
    const { owner, share, ownerName, localRoot } = this.record;
    this.set('syncing');
    try {
      await fs.mkdir(localRoot, { recursive: true });
      const listing = await this.deps.request<BodyOf<'fs_tree_result'>>(owner, { kind: 'fs_tree', reqId: randomUUID(), share, sync: true });
      const remote = new Map<string, Stat>((listing.entries ?? []).filter((e) => safeRel(e.path)).map((e) => [e.path, { dir: e.dir, size: e.size, mtime: e.mtime }]));
      const local = await scanTree(localRoot, MAX_TREE_ENTRIES);
      this.truncated = Boolean(listing.truncated) || local.truncated;
      const steps = planSync(this.base, local.tree, remote);
      this.pending = steps.filter((s) => MOVING.has(s.kind)).length;
      this.deps.changed();
      const failed: string[] = [];
      for (const step of steps) {
        if (this.stopped || this.record.paused) return;
        try {
          await this.carry(step, local.tree, remote);
        } catch (err) {
          if (OFFLINE.test(errorText(err))) throw err;
          failed.push(`${step.path}: ${errorText(err)}`);
        }
        if (MOVING.has(step.kind)) {
          this.pending = Math.max(0, this.pending - 1);
          this.deps.changed();
        }
      }
      this.deps.saveBase(this.base);
      this.files = [...this.base.values()].filter((b) => !b.dir).length;
      if (failed.length) return this.set('error', `${failed.length === 1 ? 'One file' : `${failed.length} files`} couldn’t sync. ${failed[0]}`);
      this.lastSynced = Date.now();
      this.set('synced');
    } catch (err) {
      this.deps.saveBase(this.base);
      this.pending = 0;
      const text = errorText(err);
      if (OFFLINE.test(text)) this.set('offline', `${ownerName}’s Mac is offline. Changes sync when both Macs are online.`);
      else this.set('error', text);
    }
  }

  private abs(rel: string): string {
    const root = this.realRoot();
    const abs = path.resolve(root, ...rel.split('/'));
    if (!abs.startsWith(root + path.sep)) throw new Error('Path escapes the folder');
    return abs;
  }

  private realRoot(): string {
    try {
      return realpathSync(this.record.localRoot);
    } catch {
      return path.resolve(this.record.localRoot);
    }
  }

  /** Nothing on the way to `abs` is a link out of the folder. */
  private async inside(abs: string): Promise<void> {
    const root = this.realRoot();
    for (let at = path.dirname(abs); at.length >= root.length; at = path.dirname(at)) {
      const real = await fs.realpath(at).catch(() => undefined);
      if (real === undefined) continue;
      if (real !== root && !real.startsWith(root + path.sep)) throw new Error('A link leads out of the folder');
      return;
    }
  }

  private async carry(step: Step, local: ReadonlyMap<string, Stat>, remote: ReadonlyMap<string, Stat>): Promise<void> {
    const p = step.path;
    const l = local.get(p);
    const r = remote.get(p);
    const keep = (entry: BaseEntry): void => void this.base.set(p, entry);
    switch (step.kind) {
      case 'same':
        if (l && r) keep({ dir: l.dir, size: l.size, local: l.mtime, remote: r.mtime });
        return;
      case 'forget':
        this.base.delete(p);
        return;
      case 'mkdir_local': {
        const abs = this.abs(p);
        await this.inside(abs);
        await fs.mkdir(abs, { recursive: true });
        keep({ dir: true, size: 0, local: 0, remote: r?.mtime ?? 0 });
        return this.note('folder', p, 'in');
      }
      case 'mkdir_remote':
        await this.op(p, 'mkdir');
        keep({ dir: true, size: 0, local: l?.mtime ?? 0, remote: 0 });
        return this.note('folder', p, 'out');
      case 'pull': {
        const st = await this.pull(p);
        keep({ dir: false, size: st.size, local: st.mtime, remote: r?.mtime ?? 0 });
        return this.note(l ? 'changed' : 'added', p, 'in');
      }
      case 'push': {
        const sent = await this.push(p);
        keep({ dir: false, size: sent.size, local: sent.local, remote: sent.remote });
        return this.note(r ? 'changed' : 'added', p, 'out');
      }
      case 'conflict': {
        // This Mac's copy goes up under a new name; theirs comes down under the old one. Nothing is lost.
        const aside = conflictName(p, this.deps.selfName(), new Date());
        await fs.rename(this.abs(p), this.abs(aside));
        const sent = await this.push(aside);
        this.base.set(aside, { dir: false, size: sent.size, local: sent.local, remote: sent.remote });
        const st = await this.pull(p);
        keep({ dir: false, size: st.size, local: st.mtime, remote: r?.mtime ?? 0 });
        return this.note('conflict', p, 'in');
      }
      case 'delete_local': {
        const abs = this.abs(p);
        if (await fs.lstat(abs).catch(() => undefined)) await moveToTrash(abs, this.deps.trash);
        this.forgetUnder(p);
        return this.note('removed', p, 'in');
      }
      case 'delete_remote':
        await this.op(p, 'delete');
        this.forgetUnder(p);
        return this.note('removed', p, 'out');
    }
  }

  private forgetUnder(p: string): void {
    for (const k of [...this.base.keys()]) if (k === p || k.startsWith(`${p}/`)) this.base.delete(k);
  }

  private async op(p: string, op: 'mkdir' | 'delete'): Promise<void> {
    await this.deps.request<BodyOf<'fs_op_result'>>(this.record.owner, { kind: 'fs_op', reqId: randomUUID(), share: this.record.share, path: p, op });
  }

  /** Their file, a piece at a time (each checked), into place here: → how it is now on this Mac. */
  private async pull(p: string): Promise<{ size: number; mtime: number }> {
    const abs = this.abs(p);
    await this.inside(abs);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const part = `${abs}.beluga-part`;
    const handle = await fs.open(part, 'w');
    try {
      let offset = 0;
      let total = 0;
      do {
        const chunk = await this.deps.request<BodyOf<'fs_chunk'>>(this.record.owner, { kind: 'fs_fetch', reqId: randomUUID(), share: this.record.share, path: p, offset });
        total = chunk.total ?? 0;
        const data = Buffer.from(chunk.data ?? '', 'base64');
        if (chunk.offset !== offset || (data.length === 0 && offset < total)) throw new Error('Transfer got out of sync');
        if (chunk.sha && createHash('sha256').update(data).digest('hex') !== chunk.sha) throw new Error('A piece arrived damaged');
        await handle.write(data, 0, data.length, offset);
        offset += data.length;
      } while (offset < total);
    } catch (err) {
      await handle.close();
      await fs.rm(part, { force: true });
      throw err;
    }
    await handle.close();
    await fs.rename(part, abs);
    const st = await fs.stat(abs);
    return { size: st.size, mtime: Math.round(st.mtimeMs) };
  }

  /** This Mac's file up to theirs: → its size, and its time on each side. */
  private push(p: string): Promise<{ size: number; local: number; remote: number }> {
    return pushFile(this.deps.request, this.record.owner, this.record.share, p, this.abs(p));
  }

  private note(what: SyncEvent['what'], p: string, dir: 'in' | 'out'): void {
    const who = dir === 'in' ? this.record.ownerName : 'You';
    this.deps.events([{ id: randomUUID(), owner: this.record.owner, share: this.record.share, ts: Date.now(), who, what, path: p, dir }]);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.settle);
    clearTimeout(this.recheck);
    await this.watcher?.close().catch(() => undefined);
    await this.running?.catch(() => undefined);
  }
}

/** A file of this Mac's (`abs`) up to a friend's synced folder as `rel`, a piece at a time: → its size, and its time on each side. */
export async function pushFile(request: Requester, owner: string, share: string, rel: string, abs: string): Promise<{ size: number; local: number; remote: number }> {
  const before = await fs.stat(abs);
  if (!before.isFile()) throw new Error(`${path.basename(abs)} is not a file`);
  const handle = await fs.open(abs, 'r');
  const upload = randomUUID();
  let result: BodyOf<'fs_put_result'> | undefined;
  try {
    const total = before.size;
    let offset = 0;
    do {
      const buf = Buffer.alloc(Math.min(CHUNK_BYTES, total - offset));
      const { bytesRead } = await handle.read(buf, 0, buf.length, offset);
      const data = buf.subarray(0, bytesRead);
      result = await request<BodyOf<'fs_put_result'>>(owner, { kind: 'fs_put', reqId: randomUUID(), share, path: rel, upload, offset, total, data: data.toString('base64'), sha: createHash('sha256').update(data).digest('hex') });
      offset += bytesRead;
      if (bytesRead === 0 && offset < total) throw new Error('The file got shorter while it was sent');
    } while (offset < total);
  } finally {
    await handle.close();
  }
  return { size: result?.size ?? before.size, local: Math.round(before.mtimeMs), remote: result?.mtime ?? 0 };
}
