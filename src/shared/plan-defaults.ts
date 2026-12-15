import { z } from 'zod';
import { AUTONOMIES, type Autonomy, DEFAULT_AUTONOMY, DEFAULT_PARALLEL, MAX_PARALLEL, PARALLEL_WARN_ABOVE, TESTS_AT, type TestsAt } from '../core/plans/model.js';

/**
 * How you plan (BLG-1366): what every new plan starts from, wherever it is made (New Plan, a
 * project's home, a chat's Plan with Tasks, the phone, another computer of yours). What you save in
 * New Plan or Plan Settings becomes these, and Settings › Plans shows them. Kept in settings.json as
 * `planDefaults` and the same on all your computers (machines/sync.ts). Browser-safe.
 */
export interface PlanDefaults {
  readonly autonomy: Autonomy;
  /** Never wait for me (Full Autopilot): only with Autopilot. */
  readonly fullAuto: boolean;
  /** Milestones (or tasks) at work at once. */
  readonly maxParallel: number;
  readonly testsAt: TestsAt;
}

export const PLAN_DEFAULTS: PlanDefaults = { autonomy: DEFAULT_AUTONOMY, fullAuto: false, maxParallel: DEFAULT_PARALLEL, testsAt: 'milestone' };

/** One part that is wrong (a hand-edited settings.json) falls back alone; the others stay. */
export const PlanDefaultsSchema = z.object({
  autonomy: z.enum(AUTONOMIES).catch(PLAN_DEFAULTS.autonomy),
  fullAuto: z.boolean().catch(PLAN_DEFAULTS.fullAuto),
  maxParallel: z.number().int().min(1).max(MAX_PARALLEL).catch(PLAN_DEFAULTS.maxParallel),
  testsAt: z.enum(TESTS_AT).catch(PLAN_DEFAULTS.testsAt),
});

/** A change to them (Settings' patch): all four parts, checked strictly (withPlanDefaults merges a few into what's saved). */
export const PlanDefaultsPatch = z.object({ autonomy: z.enum(AUTONOMIES), fullAuto: z.boolean(), maxParallel: z.number().int().min(1).max(MAX_PARALLEL), testsAt: z.enum(TESTS_AT) }).strict();

/** Your defaults with `change` made, whole (what setPrefs takes). Never wait for me is kept only with Autopilot. */
export function withPlanDefaults(saved: Partial<PlanDefaults> | null | undefined, change: Partial<PlanDefaults>): PlanDefaults {
  const next = planDefaultsOf({ ...planDefaultsOf(saved), ...change });
  return next.autonomy === 'autopilot' ? next : { ...next, fullAuto: false };
}

/** Your defaults, whole: what is saved, else the built-in ones. */
export function planDefaultsOf(saved: Partial<PlanDefaults> | null | undefined): PlanDefaults {
  return saved ? PlanDefaultsSchema.parse({ ...PLAN_DEFAULTS, ...saved }) : PLAN_DEFAULTS;
}

/** What a new plan may be given; what it isn't comes from your defaults. */
export interface PlanChoices {
  readonly autonomy?: Autonomy;
  readonly testsAt?: TestsAt;
  readonly fullAuto?: boolean;
  readonly maxParallel?: number;
}

/** A new plan's settings: what it was given, else your defaults. Full Autopilot only comes with Autopilot. */
export function planStartWith<T extends object>(input: T & PlanChoices, saved: Partial<PlanDefaults> | null | undefined): T & PlanDefaults {
  const d = planDefaultsOf(saved);
  const autonomy = input.fullAuto ? 'autopilot' : (input.autonomy ?? d.autonomy);
  // Never wait for me: as given, else as your defaults say when it runs the way they do.
  const fullAuto = autonomy === 'autopilot' && (input.fullAuto ?? (autonomy === d.autonomy && d.fullAuto));
  return { ...input, autonomy, fullAuto, maxParallel: input.maxParallel ?? d.maxParallel, testsAt: input.testsAt ?? d.testsAt };
}

/** The choices for milestones at once, everywhere you pick it: small steps first, then the big ones. */
export const PARALLEL_CHOICES: readonly number[] = [1, 2, 3, 4, 6, 8, 12, 16, 24, MAX_PARALLEL];

/** Said when you pick more than PARALLEL_WARN_ABOVE at once; undefined at or below it. */
export function parallelWarning(n: number): string | undefined {
  if (n <= PARALLEL_WARN_ABOVE) return undefined;
  return `${n} at once is a lot of work at the same time. Each one runs its own agent, worktree, builds and tests: it can use your plan limits fast, and slow down or freeze this computer.`;
}

/** “3 milestones” (or tasks). */
export const parallelWords = (n: number, unit: 'milestone' | 'task' = 'milestone'): string => `${n} ${unit}${n === 1 ? '' : 's'}`;
