import type { Store } from '../core/store.js';

/** How long after its link went that a device that asked for work still counts as around (BLG-1341). */
export const ASKER_GONE_MS = 15 * 60_000;

export interface AskerPresenceDeps {
  readonly store: Store;
  readonly goneMs?: number;
  readonly now?: () => number;
}

/**
 * Which of your devices are around to hear about the work they asked for here (BLG-1341): those
 * linked to this computer's door now, and those heard within `goneMs` (when their link went). Kept
 * in the state's `askers`, so the Notifier and the bell leave their work's notices to them; past
 * that time a device is left out, and this computer rings for its work after all.
 */
export class AskerPresence {
  private linked = new Set<string>();
  /** When each device's link went (the door's last-heard time). */
  private readonly heard = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: AskerPresenceDeps) {}

  /** The devices linked to the door now (each machine screen's device id). */
  linkedNow(devices: Iterable<string>): void {
    const now = this.now();
    const next = new Set(devices);
    for (const d of this.linked) if (!next.has(d)) this.heard.set(d, now);
    for (const d of next) this.heard.delete(d);
    this.linked = next;
    this.publish();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private publish(): void {
    const now = this.now();
    const gone = this.deps.goneMs ?? ASKER_GONE_MS;
    const askers: Record<string, boolean> = {};
    for (const d of this.linked) askers[d] = true;
    let soonest: number | undefined;
    for (const [d, at] of [...this.heard]) {
      const left = at + gone - now;
      if (left <= 0) {
        this.heard.delete(d);
        continue;
      }
      askers[d] = false;
      soonest = Math.min(soonest ?? left, left);
    }
    this.stop();
    if (soonest !== undefined) {
      this.timer = setTimeout(() => this.publish(), soonest + 1);
      this.timer.unref?.();
    }
    if (!same(this.deps.store.getState().askers, askers)) this.deps.store.dispatch({ type: 'askers', askers });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

const same = (a: Readonly<Record<string, boolean>>, b: Readonly<Record<string, boolean>>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};
