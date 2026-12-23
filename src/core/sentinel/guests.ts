import type { Args, Method } from '../../ipc/api.js';
import type { MetricLine } from './metrics.js';
import type { MetricSeries, Sentinel, SentinelAccess, SentinelDraft, SentinelState, StepOutput } from './model.js';

/**
 * Sentinels that live on a factory you're in, copied here (factory/sentinel-mirror.ts): the screens,
 * the boards and your agent see them beside yours. They run there: nothing here starts one, and what
 * you change goes to the factory.
 */

export type SentinelMethod = Extract<Method, `sentinel.${string}`>;
export type GuestState = Pick<SentinelState, 'items' | 'runs' | 'live' | 'nextAt'> & { readonly troubles: Readonly<Record<string, string>>; readonly metrics: Readonly<Record<string, Readonly<Record<string, MetricSeries>>>> };

export interface SentinelGuests {
  state(): GuestState;
  /** One by its id or name. */
  find(ref: string): Sentinel | undefined;
  /** Whether an id is one of theirs: a sentinel, or a run of one. */
  holds(ref: string): boolean;
  /** Yours to run and on: a board's Refresh runs it there. */
  runs(id: string): boolean;
  metricRead(id: string, name: string, since?: number): { readonly metric: MetricSeries; readonly lines: readonly MetricLine[] };
  output(sentinelId: string, stepId: string): StepOutput | undefined;
  /** A `sentinel.*` call about one of them: done on its factory; what was read before answers while it's offline. */
  call<M extends SentinelMethod>(method: M, args: Args<M>): Promise<unknown>;
  /** A new one on a factory, by its name, paused: with what it is now. */
  createOn(factory: string, draft: SentinelDraft, access: SentinelAccess): Promise<Sentinel>;
  /** Unlock one of yours for everyone on its factory, or lock it again (they go on following it). */
  setLock(id: string, unlocked: boolean): Promise<void>;
  /** Take what's new on a factory (its id) now. */
  sync(factory: string): Promise<void>;
  /** The factories you're in, by name. */
  factories(): readonly string[];
}
