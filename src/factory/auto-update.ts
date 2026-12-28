import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { readNewest } from '../core/place-file.js';
import type { UpdateStatus } from '../shared/factory-update.js';
import { writeJson } from '../net/mesh/files.js';

/**
 * Automatic updates on a factory (BLG-1574), when an admin turned them on in Upkeep: only when GitHub
 * has a release newer than what runs, and only when nothing runs. The update itself is the admin's own
 * (update-here.ts): it holds the queue, installs, and Beluga starts again. A release is tried once a
 * day at most, and the try is on disk before it starts: a restart in the middle never tries again at once.
 */

const DAY_MS = 86_400_000;
const LOOK_MS = 60 * 60_000;
const Tried = z.object({ version: z.string(), at: z.number() });

export interface AutoUpdateDeps {
  /** An admin turned automatic updates on. */
  readonly enabled: () => boolean;
  /** What runs there now, in words (none: nothing does). */
  readonly running: () => Promise<readonly string[]>;
  /** The release on GitHub newer than what runs (undefined: none, or GitHub didn't answer). */
  readonly newer: () => Promise<string | undefined>;
  /** Start the update to it (update-here.ts); it says when it can't. Undefined: this install can't update itself. */
  readonly update?: () => Promise<UpdateStatus>;
  readonly notify: (text: string) => void;
  /** Where the last try is kept. */
  readonly file: string;
  readonly now?: () => number;
}

export type AutoUpdateStep = 'off' | 'notYet' | 'waiting' | 'current' | 'updating' | 'failed' | 'unsupported';

export class FactoryAutoUpdate {
  private timer?: NodeJS.Timeout;
  private looked = Number.NEGATIVE_INFINITY;
  private looking = false;

  constructor(private readonly deps: AutoUpdateDeps) {}

  private tried(): z.infer<typeof Tried> | undefined {
    try {
      return Tried.parse(JSON.parse(readNewest(this.deps.file)));
    } catch {
      return undefined;
    }
  }

  /** One look: update now if it is on, nothing runs, and there is a newer release not tried today. */
  async tick(): Promise<AutoUpdateStep> {
    const { deps } = this;
    if (!deps.enabled()) return 'off';
    if (!deps.update) return 'unsupported';
    const now = deps.now?.() ?? Date.now();
    if (this.looking || now - this.looked < LOOK_MS) return 'notYet';
    this.looking = true;
    try {
      if ((await deps.running()).length) return 'waiting';
      this.looked = now;
      const version = await deps.newer();
      if (!version) return 'current';
      const last = this.tried();
      if (last?.version === version && now - last.at < DAY_MS) return 'notYet';
      // On disk first: if it can't be kept, no update (each restart would start another one).
      writeJson(deps.file, { version, at: now });
      // Turned off while GitHub answered.
      if (!deps.enabled()) return 'off';
      const status = await deps.update();
      if (status.state === 'restarting') return 'updating';
      deps.notify(`the automatic update to Beluga ${version} didn’t start: ${status.words}`);
      return 'failed';
    } catch (err) {
      deps.notify(`the automatic update didn’t start, so it stays on this version: ${err instanceof Error ? err.message : String(err)}`);
      return 'failed';
    } finally {
      this.looking = false;
    }
  }

  /** Look every `everyMs` (default 10 minutes; at GitHub once an hour at most). */
  watch(everyMs = 10 * 60_000): this {
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
    return this;
  }

  stop(): void {
    clearInterval(this.timer);
  }
}
