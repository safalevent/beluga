/**
 * Why a timer ran late: the engine was held up (a stall) or the computer slept. They need
 * opposite answers: after a sleep the old links are dead, after a stall they are fine and what came in
 * meanwhile waits to be read. A worker (daemon/stall-worker.ts) counts the time it runs: it goes on
 * during a stall and stops during sleep.
 */

/** Milliseconds counted so far, as a 32-bit number that wraps around; undefined: nothing counts. */
let counted: (() => number) | undefined;

export function setAwakeClock(read: (() => number) | undefined): void {
  counted = read;
}

export interface Late {
  /** How much later than planned the computer's sleep made this look. */
  readonly slept: number;
  /** How much later than planned a stall of the engine made this look. */
  readonly stalled: number;
}

/** Asked by a timer each time it runs. With nothing counting, being late is sleep, as it always was. */
export class LateWatch {
  private last: number;
  private lastCount = counted?.();

  constructor(
    private readonly everyMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.last = now();
  }

  look(): Late {
    const now = this.now();
    const count = counted?.();
    const gap = now - this.last;
    const late = Math.max(0, gap - this.everyMs);
    const awake = count === undefined || this.lastCount === undefined ? 0 : (count - this.lastCount) | 0;
    this.last = now;
    this.lastCount = count;
    const slept = Math.min(late, Math.max(0, gap - awake));
    return { slept, stalled: late - slept };
  }
}
