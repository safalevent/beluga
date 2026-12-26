import { type MeasureStep, STEP_INFO, type Sentinel, type SentinelPatch, type Step, claudeWidened, scheduleSentence } from './model.js';

/**
 * A sentinel puts itself right (docs/sentinel-bots.md, It mends itself): what its change to itself
 * comes to, and whether it may make it alone. It read a failed run to get there, and what a run
 * leaves behind is anybody's words: so alone it only turns the small screws (how long something may
 * take, which model, how a number is read, what its own looking agent is told). Whatever runs, calls
 * out, or reaches further waits for your tap, and says itself what it changes. Pure.
 */

/** What a sentinel may change of itself. */
export type MendPatch = Pick<SentinelPatch, 'steps' | 'trigger' | 'limits'>;
/** How it was, to put it back. */
export type MendWas = Pick<Sentinel, 'steps' | 'trigger' | 'limits'>;

export interface MendLook {
  /** It may do it by itself. */
  readonly alone: boolean;
  /** What changes, in words, each after "change …": “the script of “Fetch””. */
  readonly changes: readonly string[];
}

/** Longer than this is your call. */
const RUN_MINUTES_ALONE = 120;
const STEP_SECONDS_ALONE = 900;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** Fields that differ between two of a kind. */
const differ = (a: Step, b: Step): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== 'id' && !same((a as unknown as Record<string, unknown>)[k], (b as unknown as Record<string, unknown>)[k]));

/** One changed step: what of it, and whether that is a small screw. */
function ofStep(was: Step, next: Step, looks: boolean): MendLook {
  const name = `“${was.name}”`;
  if (was.kind !== next.kind) return { alone: false, changes: [`what ${name} does (${STEP_INFO[next.kind].label.toLowerCase()})`] };
  const keys = differ(was, next);
  const said: MendLook[] = keys.map((k): MendLook => {
    if (k === 'name') return { alone: true, changes: [] };
    if (k === 'timeoutSec') {
      const [a, b] = [(was as { timeoutSec: number }).timeoutSec, (next as { timeoutSec: number }).timeoutSec];
      return { alone: b <= STEP_SECONDS_ALONE, changes: [`how long ${name} may take (${a} to ${b} seconds)`] };
    }
    if (was.kind === 'claude') {
      if (k === 'prompt') return { alone: looks && was.where !== 'worktree', changes: [`what ${name} is told`] };
      if (k === 'model' || k === 'runtime' || k === 'effort' || k === 'fallbacks') return { alone: true, changes: [`the model of ${name}`] };
    }
    if (was.kind === 'measure' && (k === 'metrics' || k === 'keep')) return { alone: noButtons(next as MeasureStep), changes: [`how ${name} reads its numbers`] };
    if (was.kind === 'measure' && (k === 'source' || k === 'from')) return { alone: false, changes: [`where ${name} reads from`] };
    if (was.kind === 'script') return { alone: false, changes: [`the script of ${name}`] };
    if (was.kind === 'http' && k === 'url') return { alone: false, changes: [`the address of ${name} (${was.url} to ${(next as typeof was).url})`] };
    if (was.kind === 'http') return { alone: false, changes: [`what ${name} sends`] };
    return { alone: false, changes: [`how ${name} works`] };
  });
  return { alone: said.every((x) => x.alone), changes: [...new Set(said.flatMap((x) => x.changes))] };
}

/** A table's buttons run other sentinels: none may come in by itself. */
const noButtons = (m: MeasureStep): boolean => !m.metrics.some((x) => x.columns?.some((c) => c.type === 'action'));

/** The step with its small screws as they were. */
const screwedBack = (st: Step, was: Step | undefined): Step =>
  !was || was.kind !== st.kind ? st : ({ ...st, name: was.name, ...('timeoutSec' in was ? { timeoutSec: was.timeoutSec } : {}), ...(was.kind === 'measure' ? { metrics: was.metrics, keep: was.keep } : {}) } as Step);

/** What a change of its own comes to. */
export function mendOf(was: Sentinel, next: Sentinel): MendLook {
  const looks = was.access === 'look';
  const parts: MendLook[] = [];
  for (const st of was.steps) {
    const now = next.steps.find((x) => x.id === st.id);
    if (!now) parts.push({ alone: false, changes: [`my steps: “${st.name}” goes`] });
    else if (!same(st, now)) parts.push(ofStep(st, now, looks));
  }
  for (const st of next.steps) if (!was.steps.some((x) => x.id === st.id)) parts.push({ alone: false, changes: [`my steps: “${st.name}” comes (${STEP_INFO[st.kind].label.toLowerCase()})`] });
  const kept = next.steps.filter((x) => was.steps.some((w) => w.id === x.id)).map((x) => x.id);
  if (!same(kept, was.steps.filter((x) => kept.includes(x.id)).map((x) => x.id))) parts.push({ alone: false, changes: ['the order of my steps'] });
  // When you hear from it is yours to say.
  if (!same(was.trigger, next.trigger)) parts.push({ alone: false, changes: [`when I run (${scheduleSentence(next.trigger)})`] });
  if (was.limits.minutes !== next.limits.minutes) parts.push({ alone: next.limits.minutes <= RUN_MINUTES_ALONE, changes: [`how long a run may take (${was.limits.minutes} to ${next.limits.minutes} minutes)`] });
  if (!same({ ...was.limits, minutes: 0 }, { ...next.limits, minutes: 0 })) parts.push({ alone: false, changes: ['my limits'] });
  // The rule for any change nobody watches holds here too, but for the small screws of a step that runs something.
  const besides = { ...next, steps: next.steps.map((st) => screwedBack(st, was.steps.find((x) => x.id === st.id))) };
  return { alone: parts.every((x) => x.alone) && !claudeWidened(was, besides), changes: parts.flatMap((x) => x.changes) };
}

/** What changes, as one part of a sentence. */
export const changeWords = (changes: readonly string[]): string => (changes.length < 2 ? (changes[0] ?? 'myself') : `${changes.slice(0, -1).join(', ')} and ${changes.at(-1)!}`);
