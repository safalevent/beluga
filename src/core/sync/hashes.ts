import { createHash, type Hash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../../net/mesh/files.js';
import type { Stat, Tree } from './plan.js';

/**
 * Content ids for synced folders (BLG-1373): a file is known by what's in it, so a file only touched,
 * renamed or copied isn't sent again. An id is the first 128 bits of the file's SHA-256, as hex.
 */
export const idOf = (h: Hash): string => h.digest('hex').slice(0, 32);

/** The content id of a file on this Mac (read as a stream: any size). */
export async function hashFile(abs: string): Promise<string> {
  const h = createHash('sha256');
  for await (const piece of createReadStream(abs)) h.update(piece as Buffer);
  return idOf(h);
}

/** How long a listing waits for hashing before it goes with the ids it has (the rest come next time). */
export const HASH_BUDGET_MS = 4_000;

interface Known {
  readonly size: number;
  readonly mtime: number;
  readonly hash: string;
}

/**
 * The content ids of one folder's files, kept by size and time so a file that didn't change isn't read
 * again, and saved (`file`) so a restart doesn't read the whole folder again. Hashing runs one file at a
 * time in the background; `ids` waits for it only so long.
 */
export class HashIndex {
  private readonly known = new Map<string, Known>();
  private readonly queue = new Set<string>();
  private worker?: Promise<void>;
  private dirty = false;

  constructor(
    private readonly root: string,
    private readonly file?: string,
  ) {
    const saved = file ? (readJson(file) as { entries?: unknown } | undefined) : undefined;
    if (!Array.isArray(saved?.entries)) return;
    for (const e of saved.entries as unknown[]) {
      if (!Array.isArray(e) || typeof e[0] !== 'string') continue;
      const k = e[1] as Partial<Known> | undefined;
      if (k && typeof k.size === 'number' && typeof k.mtime === 'number' && typeof k.hash === 'string' && /^[0-9a-f]{32}$/.test(k.hash)) this.known.set(e[0], { size: k.size, mtime: k.mtime, hash: k.hash });
    }
  }

  /** The id of `rel` if it's known for the file as it is (`st`). */
  get(rel: string, st: Pick<Stat, 'size' | 'mtime'>): string | undefined {
    const k = this.known.get(rel);
    return k && k.size === st.size && k.mtime === st.mtime ? k.hash : undefined;
  }

  /** A file this Mac just wrote, whose id is known already (no need to read it again). */
  set(rel: string, st: Pick<Stat, 'size' | 'mtime'>, hash: string): void {
    this.known.set(rel, { size: st.size, mtime: st.mtime, hash });
    this.dirty = true;
  }

  /**
   * `tree` with each file's content id, as far as hashing gets within `budgetMs`: files not hashed yet
   * go without one (sync then compares them by size and time, as before) and are hashed meanwhile.
   */
  async withIds(tree: Tree, budgetMs = HASH_BUDGET_MS): Promise<Map<string, Stat>> {
    for (const rel of [...this.known.keys()]) {
      if (tree.get(rel)?.dir !== false) {
        this.known.delete(rel);
        this.dirty = true;
      }
    }
    for (const [rel, st] of tree) if (!st.dir && !this.get(rel, st)) this.queue.add(rel);
    if (this.queue.size) {
      const work = this.drain();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, budgetMs)))]);
      clearTimeout(timer);
    }
    this.save();
    const out = new Map<string, Stat>();
    for (const [rel, st] of tree) {
      const hash = st.dir ? undefined : this.get(rel, st);
      out.set(rel, hash ? { ...st, hash } : st);
    }
    return out;
  }

  private drain(): Promise<void> {
    this.worker ??= (async () => {
      try {
        while (this.queue.size) {
          const rel = this.queue.values().next().value as string;
          this.queue.delete(rel);
          await this.hashOne(rel);
        }
      } finally {
        this.worker = undefined;
        this.save();
      }
    })();
    return this.worker;
  }

  private async hashOne(rel: string): Promise<void> {
    const abs = path.join(this.root, ...rel.split('/'));
    const before = await fs.stat(abs).catch(() => undefined);
    if (!before?.isFile()) return;
    const hash = await hashFile(abs).catch(() => undefined);
    const after = await fs.stat(abs).catch(() => undefined);
    // Changed while it was read: hashed again next time it settles.
    if (!hash || !after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) return;
    this.set(rel, { size: after.size, mtime: Math.round(after.mtimeMs) }, hash);
  }

  private save(): void {
    if (!this.dirty || !this.file) return;
    this.dirty = false;
    writeJson(this.file, { entries: [...this.known] });
  }
}

/**
 * One id for a whole folder as it is (BLG-1373): every path, its kind, size and content id (its time
 * when the id isn't known yet). Times are left out otherwise, so two Macs holding the same files have
 * the same digest: a friend's copy can be told up to date by this alone.
 */
export function treeDigest(tree: Tree): string {
  const h = createHash('sha256');
  for (const p of [...tree.keys()].sort()) {
    const st = tree.get(p)!;
    h.update(`${p}\0${st.dir ? 1 : 0}\0${st.size}\0${st.dir ? '' : (st.hash ?? `m${st.mtime}`)}\n`);
  }
  return idOf(h);
}
