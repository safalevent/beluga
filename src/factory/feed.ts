import type { DaemonFrame } from '../ipc/protocol.js';
import { diffView } from '../shared/factory-events.js';
import type { FactoryView } from '../shared/factory.js';
import type { AskedBy } from '../shared/asked-by.js';

/**
 * A factory's pushes to its members' links (BLG-1640, decision live-link-lean). Each member daemon
 * keeps one link here that asked for the feed; it gets its view whole once, then only what changed.
 * Something changing here (an action, a call) marks every link: each builds its member's view once
 * per batch window, sends the difference with the next version, and sends nothing when nothing they
 * see changed. One timer per link, never one per item: a burst is one batch, fan-out O(members).
 */

/** How long a burst of changes is gathered before it goes (50–100 ms in the brief). */
export const FEED_BATCH_MS = 75;
/** A batch with more events than this goes as one snapshot instead (BLG-1677: a cap, and cheaper by then). */
export const MAX_EVENTS = 200;

export interface FeedOptions {
  /** The factory as this member sees it now (undefined: not a factory any more). */
  readonly viewFor: (asker: AskedBy) => FactoryView | undefined;
  readonly batchMs?: number;
  readonly log?: (line: string) => void;
}

interface Sub {
  readonly asker: AskedBy;
  readonly send: (frame: DaemonFrame) => void;
  v: number;
  last?: FactoryView;
  timer?: NodeJS.Timeout;
}

export class FactoryFeed {
  private readonly subs = new Map<string, Sub>();

  constructor(private readonly opts: FeedOptions) {}

  get size(): number {
    return this.subs.size;
  }

  /** A member's link asked for the feed: its view now, as version 0. */
  add(id: string, asker: AskedBy, send: (frame: DaemonFrame) => void): void {
    const sub: Sub = { asker, send, v: 0 };
    this.subs.set(id, sub);
    this.snapshot(sub);
  }

  remove(id: string): void {
    const sub = this.subs.get(id);
    if (sub) clearTimeout(sub.timer);
    this.subs.delete(id);
  }

  /** The member missed a version: its view whole again, at the version it has reached. */
  resync(id: string): void {
    const sub = this.subs.get(id);
    if (sub) this.snapshot(sub);
  }

  /** Something here changed: every link looks once its batch window is over. */
  changed(): void {
    for (const sub of this.subs.values()) sub.timer ??= this.later(sub);
  }

  stop(): void {
    for (const id of [...this.subs.keys()]) this.remove(id);
  }

  private later(sub: Sub): NodeJS.Timeout {
    const timer = setTimeout(() => {
      sub.timer = undefined;
      this.flush(sub);
    }, this.opts.batchMs ?? FEED_BATCH_MS);
    timer.unref?.();
    return timer;
  }

  private flush(sub: Sub): void {
    const view = this.viewOf(sub);
    if (!view) return;
    if (!sub.last) return this.snapshot(sub);
    const events = diffView(sub.last, view);
    if (!events.length) {
      sub.last = view;
      return;
    }
    if (events.length > MAX_EVENTS) return this.snapshot(sub);
    sub.last = view;
    sub.v++;
    sub.send({ t: 'factory_events', v: sub.v, events });
  }

  private snapshot(sub: Sub): void {
    clearTimeout(sub.timer);
    sub.timer = undefined;
    const view = this.viewOf(sub);
    if (!view) return;
    sub.last = view;
    sub.send({ t: 'factory_snapshot', v: sub.v, view });
  }

  private viewOf(sub: Sub): FactoryView | undefined {
    try {
      return this.opts.viewFor(sub.asker);
    } catch (err) {
      this.opts.log?.(`factory feed: couldn't build ${sub.asker.name}'s view: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }
}
