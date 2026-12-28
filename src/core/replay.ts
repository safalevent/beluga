import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Messages that make this computer do something must be this fresh (sender's clock, signed). */
export const FRESH_MS = 10 * 60_000;

/**
 * Remembers recent requests (by their signed id) across restarts, so one captured earlier can't
 * be replayed to you later, not even by the host relaying the room. Anything older than the
 * freshness window is refused anyway, so that's all it needs to remember.
 */
export class ReplayGuard {
  private seen = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  /** Counts the writes: an older one that ends late is dropped. */
  private writes = 0;

  constructor(
    private readonly file?: string,
    private readonly windowMs = FRESH_MS,
    private readonly now: () => number = Date.now,
  ) {
    if (!file) return;
    this.readFile();
    this.prune();
  }

  /** Take in what's in the file (nothing remembered yet: nothing to take). */
  private readFile(): void {
    if (!this.file) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      for (const [id, at] of Object.entries(raw)) if (typeof at === 'number' && !this.seen.has(id)) this.seen.set(id, at);
    } catch {
      // Nothing remembered yet.
    }
  }

  /** True when the message is fresh and new (it's then remembered); false for stale or repeated ones. */
  admit(id: string, sentAt: number): boolean {
    const now = this.now();
    if (Math.abs(now - sentAt) > this.windowMs) return false;
    if (this.seen.has(id)) return false;
    this.seen.set(id, sentAt);
    this.schedule();
    return true;
  }

  private prune(): void {
    const cutoff = this.now() - this.windowMs * 2;
    for (const [id, at] of this.seen) if (at < cutoff) this.seen.delete(id);
  }

  private schedule(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => void this.flushAside(), 500);
    this.timer.unref?.();
  }

  /** What to write now, and where to first; undefined: nowhere. */
  private next(): { readonly file: string; readonly tmp: string; readonly text: string } | undefined {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.file) return undefined;
    // Another Beluga with your identity (in another room) writes the same file: keep what it saw too.
    this.readFile();
    this.prune();
    mkdirSync(path.dirname(this.file), { recursive: true });
    return { file: this.file, tmp: `${this.file}.${process.pid}.${++this.writes}.tmp`, text: JSON.stringify(Object.fromEntries(this.seen)) };
  }

  /** Write it now, before going on (quitting). */
  flush(): void {
    try {
      const w = this.next();
      if (!w) return;
      writeFileSync(w.tmp, w.text, { mode: 0o600 });
      renameSync(w.tmp, w.file);
    } catch {
      // Best effort: the freshness window still applies.
    }
  }

  /** The same off the engine's thread: a busy disk holds a small write up for a second. */
  private async flushAside(): Promise<void> {
    try {
      const w = this.next();
      if (!w) return;
      const mine = this.writes;
      await writeFile(w.tmp, w.text, { mode: 0o600 });
      if (mine !== this.writes) return void (await rm(w.tmp, { force: true }));
      await rename(w.tmp, w.file);
      // A newer one went meanwhile, and this may have landed on it.
      if (mine !== this.writes) this.schedule();
    } catch {
      // As in flush.
    }
  }
}
