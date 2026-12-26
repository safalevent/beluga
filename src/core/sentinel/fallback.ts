import type { AgentRef } from '../../protocol.js';
import type { ClaudeStep, ModelChoice, TriedModel } from './model.js';

/**
 * Which model does an agent step (docs/sentinel.md §1, "Models and fallbacks"): the step's own
 * choice first, then its fallbacks in order. The next one is tried only when a model could not do
 * the work (it's down, signed out, at its limit), never because the agent's answer was bad, the time
 * ran out or you stopped it. Pure.
 */

/** Fallbacks a step may have. */
export const MAX_FALLBACKS = 5;

/** The step's choices in the order they're tried. */
export function choicesOf(step: Pick<ClaudeStep, 'runtime' | 'model' | 'effort' | 'runsWith' | 'fallbacks'>): readonly ModelChoice[] {
  const { runtime, model, effort, runsWith } = step;
  return [{ ...(runtime ? { runtime } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(runsWith ? { runsWith } : {}) }, ...(step.fallbacks ?? [])];
}

/** A step that names no agent, model or way to run takes the pick of its sentinel's own chat, when there is one: the model you gave it there does its work too. */
export function withPick(step: ClaudeStep, pick: ModelChoice | undefined): ClaudeStep {
  if (!pick || step.runtime || step.model || step.runsWith) return step;
  return { ...step, ...(pick.runtime ? { runtime: pick.runtime } : {}), ...(pick.model ? { model: pick.model } : {}), ...(!step.effort && pick.effort ? { effort: pick.effort } : {}) };
}

/** One choice, looked at right before it's used. */
export interface ReadyModel {
  /** What the run's page calls it ("Qwen3 Coder on lucebox", "Your Claude"). */
  readonly label: string;
  /** Why it can't run now, in words; undefined: it can. */
  readonly why?: string;
  /** The agent the run's chat is set to; undefined: the default one. */
  readonly agent?: AgentRef;
  /** Puts the run's chat on it (a factory keeps an account per chat). */
  readonly use?: (workspaceId: string) => void;
}

/** Words an agent's error has when its model could not answer at all. Not a tool's or a test's failure: those are in the answer. */
const DOWN =
  /usage limit|rate.?limit|limit (?:was )?reached|out of (?:extra )?usage|overloaded|(?:api error|status|http)[^\n]{0,20}\b(?:429|5\d\d)\b|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|fetch failed|socket hang up|connection (?:was )?(?:refused|reset|closed|error)|not signed in|sign in again|(?:invalid|expired)[^\n]{0,20}(?:api key|token|credentials)|authentication[_ ]?(?:error|failed)|isn[’']t running|not running on|can[’']t run on|isn[’']t one of|model[^\n]{0,40}(?:not found|does not exist|unavailable|failed to load)|at its (?:usage |spend(?:ing)? )?limit|is at its limit/i;

/** Whether a step failed because its model could not do the work, so another one may. */
export const modelWentAway = (why: string): boolean => DOWN.test(why);

/** What a run says when none of a step's models could run: this start marks it (it's no fault of the sentinel). */
export const NO_MODEL = 'No model could run it';

export function noModelWords(tried: readonly TriedModel[]): string {
  if (tried.length === 1) return `${NO_MODEL}. ${tried[0]!.label}: ${tried[0]!.why}`;
  return `${NO_MODEL}. ${tried.map((t) => `${t.label}: ${t.why.replace(/[.\s]+$/, '')}`).join('. ')}.`;
}

export const failedOnModel = (run: { readonly state: string; readonly why?: string }): boolean => run.state === 'failed' && (run.why?.startsWith(NO_MODEL) ?? false);

/** What the next model is told when the one before it stopped in the middle of the step. */
export const takeOverNote = (label: string): string =>
  `[Beluga: ${label} started this step and stopped before it finished, because its model went away. You do the step now. Look at what is already here (files changed, commits, tasks made) before you repeat anything.]`;
