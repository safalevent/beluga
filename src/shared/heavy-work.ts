import { z } from 'zod';

/**
 * Heavy work (BLG-1212): tests, builds and type checks your agents start take turns, machine-wide,
 * so ten worktrees testing at once don't push the Mac into swap. How many run at once, and with how
 * many workers each, follows the Mac's memory and cores (Auto), a preset, or your own numbers
 * (Settings › Claude › Working at once). While memory is tight, only one starts at a time.
 * Browser-safe: zod only. The gate itself is src/workspaces/heavy-work.ts.
 */

export const HEAVY_MODES = ['auto', 'gentle', 'fast', 'custom', 'off'] as const;
export type HeavyMode = (typeof HEAVY_MODES)[number];

export const HEAVY_RUNS_MAX = 8;
export const HEAVY_WORKERS_MAX = 32;

export const HeavyWork = z.object({
  mode: z.enum(HEAVY_MODES),
  /** Custom: heavy commands at once on this computer. */
  runs: z.number().int().min(1).max(HEAVY_RUNS_MAX),
  /** Custom: workers each one may use (vitest, cargo, go, pytest-xdist). */
  workers: z.number().int().min(1).max(HEAVY_WORKERS_MAX),
});
export type HeavyWork = z.infer<typeof HeavyWork>;

export const HEAVY_WORK_DEFAULT: HeavyWork = { mode: 'auto', runs: 2, workers: 4 };

/** What this computer has. */
export interface MachineSize {
  /** Total memory, in GB. */
  readonly memGB: number;
  readonly cores: number;
}

/** What heavy work gets on this computer. */
export interface HeavyBudget {
  /** Heavy commands at once. */
  readonly runs: number;
  /** Workers each one may use. */
  readonly workers: number;
  /** Below this much free memory (percent), only one starts at a time. */
  readonly lowMemory: number;
}

/** Memory kept for macOS, your apps and the agents themselves (GB). */
const KEPT_GB = 6;
/** What one heavy run takes, at most, before workers (GB). */
const RUN_GB = 5;
/** What one test worker takes (GB). */
const WORKER_GB = 0.75;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.floor(n)));

/** Auto: a run per 4 cores and per 5 GB to spare; workers share the cores and the memory left. */
function autoBudget(size: MachineSize): HeavyBudget {
  const cores = Math.max(1, Math.floor(size.cores));
  const spare = Math.max(0, size.memGB - KEPT_GB);
  const runs = clamp(Math.min(cores / 4, spare / RUN_GB), 1, HEAVY_RUNS_MAX);
  const workers = clamp(Math.min(cores / runs, spare / runs / WORKER_GB), 1, Math.min(cores, HEAVY_WORKERS_MAX));
  return { runs, workers, lowMemory: 20 };
}

/** What heavy work gets on a computer of this size; undefined: Off (nothing waits). */
export function heavyBudget(pref: HeavyWork, size: MachineSize): HeavyBudget | undefined {
  const cores = Math.max(1, Math.floor(size.cores));
  const auto = autoBudget(size);
  switch (pref.mode) {
    case 'off':
      return undefined;
    case 'gentle':
      return { runs: Math.max(1, Math.ceil(auto.runs / 2)), workers: Math.max(1, Math.ceil(auto.workers / 2)), lowMemory: 35 };
    case 'fast':
      return { runs: Math.min(HEAVY_RUNS_MAX, auto.runs * 2), workers: clamp(Math.max(auto.workers, cores / 2), 1, Math.min(cores, HEAVY_WORKERS_MAX)), lowMemory: 10 };
    case 'custom':
      return { runs: clamp(pref.runs, 1, HEAVY_RUNS_MAX), workers: clamp(pref.workers, 1, Math.min(cores, HEAVY_WORKERS_MAX)), lowMemory: 20 };
    default:
      return auto;
  }
}

/** One heavy command running now (the gate's slot). */
export interface HeavyRun {
  readonly label: string;
  readonly since: number;
}

/** Heavy work on this computer now (heavyWork.status). */
export interface HeavyStatus {
  readonly size: MachineSize;
  /** What it gets with the setting now; undefined: Off. */
  readonly budget?: HeavyBudget;
  /** Free memory now, in percent (macOS: the kernel's memory level). */
  readonly freeMemory?: number;
  readonly running: readonly HeavyRun[];
}

/** The line Settings shows: "3 at once, 4 workers each (24 GB, 14 cores)". */
export function heavyBudgetLine(status: Pick<HeavyStatus, 'size' | 'budget'>): string {
  const size = `${Math.round(status.size.memGB)} GB, ${status.size.cores} cores`;
  if (!status.budget) return `Not limited. Every agent runs its tests and builds at once (${size}).`;
  const { runs, workers } = status.budget;
  return `${runs} at once, ${workers} worker${workers === 1 ? '' : 's'} each (${size}). When memory is low, one at a time.`;
}
