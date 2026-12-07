/**
 * Advanced Planning, sent: the plan is being made (by the daemon, or with a new worktree), and the
 * box keeps showing Advanced Planning until it arrives, instead of falling back to Act for a moment.
 * Kept per conversation for a while only: if the plan never shows, the box goes back as it was.
 */

/** How long the box waits for a plan to show before it stops saying Advanced Planning. */
export const PLAN_WAIT_MS = 120_000;

export interface PlanWaits {
  /** The plan for this conversation is on its way (sent now). */
  readonly expect: (key: string, now?: number) => void;
  /** Still waiting for it (not arrived, not given up). */
  readonly waiting: (key: string, now?: number) => boolean;
  /** It arrived, the send failed, or another mode was picked. */
  readonly settle: (key: string) => void;
}

export function planWaits(waitMs: number = PLAN_WAIT_MS): PlanWaits {
  let until: ReadonlyMap<string, number> = new Map();
  return {
    expect: (key, now = Date.now()) => {
      until = new Map(until).set(key, now + waitMs);
    },
    waiting: (key, now = Date.now()) => (until.get(key) ?? 0) > now,
    settle: (key) => {
      if (!until.has(key)) return;
      const next = new Map(until);
      next.delete(key);
      until = next;
    },
  };
}
