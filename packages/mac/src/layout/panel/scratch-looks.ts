/**
 * One look per scratch folder, shared by everything that shows it (BLG-1752): the Scratch tab's list,
 * All, the chips' new-file dots and the panel tab's own dot. Each used to ask the daemon for itself,
 * and started from nothing every time. Here a folder is asked about once, as often as its keenest
 * watcher wants, and its last listing is kept: shown at once when you come back to it, while the next
 * look is on its way. No React and no DOM, so it's tested on its own.
 */

import { oneAtATime } from '../../lib/one-at-a-time.js';

/** What a folder holds, as last looked: undefined before the first answer, null when there's no folder. */
export type Looked<T> = T | null | undefined;

interface Watcher {
  readonly every: number;
  readonly told: () => void;
}

interface Folder<T> {
  /** How it's looked at: as the last one to watch it asked. */
  ask: () => PromiseLike<Looked<T>>;
  value: Looked<T>;
  sig: string | undefined;
  /** The first look failed, and none has answered since. */
  failed: boolean;
  /** Why it did. */
  why?: string;
  readonly watchers: Set<Watcher>;
  look: () => void;
  stop?: () => void;
  every?: number;
}

/** How many folders nobody looks at now keep their last listing. */
const KEPT = 60;

export interface LooksOptions<T> {
  /** Says whether two listings read the same (a listing that didn't change is not told). */
  readonly signature: (value: T) => string;
  /** Beats every `ms` while the window can be seen; returns a stop. */
  readonly repeat: (tick: () => void, ms: number) => () => void;
  readonly canLook: () => boolean;
}

export class ScratchLooks<T> {
  private readonly folders = new Map<string, Folder<T>>();

  constructor(private readonly opts: LooksOptions<T>) {}

  /** The last listing kept (undefined: never looked, or the first look is still on its way). */
  last(key: string): Looked<T> {
    return this.folders.get(key)?.value;
  }

  /** The first look failed and nothing has answered since: there is nothing to wait for on screen. */
  failed(key: string): boolean {
    return this.folders.get(key)?.failed ?? false;
  }

  /** Why the first look failed (undefined while it hasn't). */
  why(key: string): string | undefined {
    const folder = this.folders.get(key);
    return folder?.failed ? folder.why : undefined;
  }

  /** Look now and every `every` ms, telling `told` when what's there changed. Returns a stop. */
  watch(key: string, ask: () => PromiseLike<Looked<T>>, every: number, told: () => void): () => void {
    const folder = this.folders.get(key) ?? this.open(key, ask);
    // Opened again after a failed look: it gets its chance before the screen says so.
    if (!folder.watchers.size) folder.failed = false;
    folder.ask = ask;
    const watcher: Watcher = { every, told };
    folder.watchers.add(watcher);
    this.pace(folder);
    folder.look();
    return () => {
      if (!folder.watchers.delete(watcher)) return;
      this.pace(folder);
      if (!folder.watchers.size) this.trim(key, folder);
    };
  }

  private open(key: string, ask: () => PromiseLike<Looked<T>>): Folder<T> {
    const tell = (): void => folder.watchers.forEach((w) => w.told());
    const folder: Folder<T> = {
      ask,
      value: undefined,
      sig: undefined,
      failed: false,
      watchers: new Set(),
      // One look at a time: a slow answer is waited for, not asked again behind it.
      look: oneAtATime(() => {
        if (!folder.watchers.size || !this.opts.canLook()) return;
        return folder.ask().then(
          (res) => {
            const sig = res ? this.opts.signature(res) : 'none';
            if (sig === folder.sig) return;
            folder.sig = sig;
            folder.value = res ?? null;
            folder.failed = false;
            tell();
          },
          (err: unknown) => {
            const why = err instanceof Error ? err.message : String(err);
            // Nothing yet: say so; otherwise the last listing stays until the next look.
            if (folder.sig !== undefined || (folder.failed && folder.why === why)) return;
            folder.failed = true;
            folder.why = why;
            tell();
          },
        );
      }),
    };
    this.folders.set(key, folder);
    return folder;
  }

  /** As often as the keenest watcher wants; not at all with none. */
  private pace(folder: Folder<T>): void {
    const every = folder.watchers.size ? Math.min(...[...folder.watchers].map((w) => w.every)) : undefined;
    if (every === folder.every) return;
    folder.stop?.();
    folder.every = every;
    folder.stop = every === undefined ? undefined : this.opts.repeat(folder.look, every);
  }

  /** The folder just left is the newest kept; past KEPT, the one left longest ago goes. */
  private trim(key: string, folder: Folder<T>): void {
    this.folders.delete(key);
    this.folders.set(key, folder);
    const idle = [...this.folders].filter(([, f]) => !f.watchers.size);
    for (const [old] of idle.slice(0, Math.max(0, idle.length - KEPT))) this.folders.delete(old);
  }
}
