import { promises as fs, watch } from 'node:fs';
import path from 'node:path';
import { SHOWN_SCRATCH_DIRS } from '../shared/scratch-dir.js';
import { type ScratchFile, listScratch, noLinks } from './scratch.js';

/**
 * A workspace's scratch listing, kept between looks (BLG-1880). The Scratch tab asks every moment, and
 * a listing reads every file's size and time: with thousands of files that kept the daemon busy while
 * nothing changed. Here the folders are watched, and the last listing is the answer until something in
 * them changes, so a screen can ask as often as it likes and still see a new file at its next look.
 */

/** Change events can start a moment after the watcher: a listing begun sooner isn't trusted yet. */
const SETTLE_MS = 500;
/** A quiet folder is still listed again now and then, in case an event was lost. */
const RECHECK_MS = 10_000;
/** …and a slow one less often: at most a twentieth of the time goes to it. */
const RECHECK_COST = 20;
/** A listing this slow is paced while its folder changes, or where nothing tells of changes. */
const SLOW_MS = 50;
/** …to at most a tenth of the time. */
const PACE_COST = 10;
/** Nobody asked for this long: the watchers close and the listing goes. */
const IDLE_MS = 30_000;

/** Watches a folder and all in it; returns a stop, or undefined when it can't be watched. */
export type WatchTree = (dir: string, changed: () => void, lost: () => void) => (() => void) | undefined;

/**
 * macOS only: one cheap event stream for a whole tree. Node watches a tree on Linux file by file, and
 * on Windows an open watcher can keep a worktree's folder from being removed: those are paced instead.
 */
const watchTree: WatchTree = (dir, changed, lost) => {
  if (process.platform !== 'darwin') return undefined;
  try {
    const watcher = watch(dir, { recursive: true, persistent: false }, changed);
    watcher.on('error', lost);
    return () => watcher.close();
  } catch {
    return undefined;
  }
};

interface Kept {
  readonly files: readonly ScratchFile[];
  readonly at: number;
  readonly took: number;
  /** The folder's change count as the listing began: a file written during it makes it old. */
  readonly change: number;
}

interface Watched {
  /** Which folder it is on the disk: another one in its place is watched anew. */
  readonly id: string;
  stop: (() => void) | undefined;
}

interface Folder {
  readonly watched: Map<string, Watched>;
  watchedSince: number;
  change: number;
  kept?: Kept;
  asking?: Promise<readonly ScratchFile[]>;
  idle?: NodeJS.Timeout;
}

export interface ListingsOptions {
  readonly list?: (dir: string) => Promise<readonly ScratchFile[]>;
  readonly watch?: WatchTree;
  readonly now?: () => number;
  readonly idleMs?: number;
}

export class ScratchListings {
  private readonly folders = new Map<string, Folder>();
  private readonly list: (dir: string) => Promise<readonly ScratchFile[]>;
  private readonly watchTree: WatchTree;
  private readonly now: () => number;
  private readonly idleMs: number;

  constructor(opts: ListingsOptions = {}) {
    this.list = opts.list ?? listScratch;
    this.watchTree = opts.watch ?? watchTree;
    this.now = opts.now ?? (() => performance.now());
    this.idleMs = opts.idleMs ?? IDLE_MS;
  }

  /** What's in the workspace's shown folders, newest first. Everyone asking at once shares one look. */
  of(dir: string): Promise<readonly ScratchFile[]> {
    const folder = this.folders.get(dir) ?? this.open(dir);
    clearTimeout(folder.idle);
    folder.idle = setTimeout(() => this.close(dir, folder), this.idleMs);
    folder.idle.unref();
    folder.asking ??= this.look(dir, folder).finally(() => {
      folder.asking = undefined;
    });
    return folder.asking;
  }

  private open(dir: string): Folder {
    const folder: Folder = { watched: new Map(), watchedSince: 0, change: 0 };
    this.folders.set(dir, folder);
    return folder;
  }

  private close(dir: string, folder: Folder): void {
    // A look still going would open watchers nobody closes: wait for it.
    if (folder.asking) {
      const again = (): void => this.close(dir, folder);
      folder.asking.then(again, again);
      return;
    }
    for (const w of folder.watched.values()) w.stop?.();
    this.folders.delete(dir);
  }

  private async look(dir: string, folder: Folder): Promise<readonly ScratchFile[]> {
    await this.follow(dir, folder);
    if (folder.kept && this.stillGood(folder, folder.kept)) return folder.kept.files;
    const at = this.now();
    const change = folder.change;
    const files = await this.list(dir);
    folder.kept = { files, at, took: this.now() - at, change };
    return files;
  }

  private stillGood(folder: Folder, kept: Kept): boolean {
    const age = this.now() - kept.at;
    if (kept.took >= SLOW_MS && age < kept.took * PACE_COST) return true;
    const told = [...folder.watched.values()].every((w) => w.stop);
    if (!told || kept.change !== folder.change || kept.at < folder.watchedSince + SETTLE_MS) return false;
    return age < Math.max(RECHECK_MS, kept.took * RECHECK_COST);
  }

  /** Watch the shown folders as they are now: one made, removed or replaced since the last look counts as a change. */
  private async follow(dir: string, folder: Folder): Promise<void> {
    for (const rel of SHOWN_SCRATCH_DIRS) {
      const abs = path.join(dir, rel);
      const st = (await noLinks(dir, rel)) ? await fs.lstat(abs).catch(() => undefined) : undefined;
      const id = st && `${st.dev}:${st.ino}`;
      const was = folder.watched.get(rel);
      if (was?.id === id) continue;
      was?.stop?.();
      folder.watched.delete(rel);
      folder.kept = undefined;
      if (!id) continue;
      const watched: Watched = { id, stop: undefined };
      watched.stop = this.watchTree(
        abs,
        () => {
          folder.change += 1;
        },
        () => {
          watched.stop?.();
          watched.stop = undefined;
        },
      );
      folder.watched.set(rel, watched);
      folder.watchedSince = this.now();
    }
  }
}

const listings = new ScratchListings();

/** The workspace's scratch listing, from the last look while nothing changed (see ScratchListings). */
export const scratchListing = (dir: string): Promise<readonly ScratchFile[]> => listings.of(dir);
