import type { CommandEstimate } from './steps.js';
import { formatDuration } from './text.js';

/**
 * A running command that has an estimate (BLG-1378), as the chat draws it: how full its bar is,
 * and the few words beside it. Pure; browser-safe.
 */

export interface CommandEta {
  /** How far along, 0 to 1 (1 once past the usual time). */
  readonly fraction: number;
  /** Past the usual time. */
  readonly over: boolean;
  /** Beside the clock: "about 1m10s left", "almost done", "1m05s over usual". */
  readonly words: string;
  /** The row's tooltip: where the estimate comes from. */
  readonly why: string;
}

/** A time said roughly: to 5s under a minute and a half, else to 10s, else to 30s past five minutes. */
export function roughly(ms: number): string {
  const step = ms < 90_000 ? 5_000 : ms < 300_000 ? 10_000 : 30_000;
  return formatDuration(Math.max(step, Math.round(ms / step) * step));
}

/** "the last run", "the last 4 runs". */
const runsWords = (runs: number): string => (runs === 1 ? 'the last run' : `the last ${runs} runs`);

export function commandEta(estimate: CommandEstimate, elapsedMs: number): CommandEta {
  const fraction = estimate.ms > 0 ? Math.max(0, elapsedMs / estimate.ms) : 1;
  const over = fraction > 1;
  const left = estimate.ms - elapsedMs;
  const words = over ? `${roughly(-left)} over usual` : fraction >= 0.92 ? 'almost done' : `about ${roughly(left)} left`;
  const range = estimate.runs > 1 && estimate.highMs - estimate.lowMs >= 5_000 ? ` (${roughly(estimate.lowMs)} to ${roughly(estimate.highMs)})` : '';
  const sleep = estimate.sleepMs ? `a ${roughly(estimate.sleepMs)} sleep` : '';
  const why = !estimate.runs
    ? `Waits about ${roughly(estimate.ms)}: ${sleep || 'its sleep'}.`
    : `Usually takes about ${roughly(estimate.ms)} here: ${sleep ? `${sleep}, plus the rest from ` : 'from '}${runsWords(estimate.runs)}${range}.`;
  return { fraction: Math.min(1, fraction), over, words, why };
}
