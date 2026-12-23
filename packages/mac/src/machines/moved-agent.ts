// Relative, not @beluga: the root's tests and typecheck read this file too.
import type { AgentRef } from '../../../../src/protocol.js';
import type { RuntimeChoice, RuntimeModel } from '../../../../src/shared/agent-runtimes.js';
import { type FactoryView, type RunsWith } from '../../../../src/shared/factory.js';
import { LOCAL_RUNTIME } from '../../../../src/shared/local-endpoints.js';
import { type AgentOption, agentChoices, agentForChoice, choiceForAgent } from '../../../../src/ui/agent-choice.js';
import type { Effort } from '../../../../src/shared/settings-schema.js';

/**
 * The agent a chat or worktree goes on with where Runs on (or Continue On ▸) takes it. Beluga never
 * swaps it for another by itself: a chat on a factory's local model that lands on a computer without
 * that model would otherwise go on with your own Claude there, on your plan, and nobody picked that.
 * So it keeps its agent where that computer has it; where it doesn't, you pick one before it goes.
 */

/** An agent, model and effort picked for work before it is there (each unset: that computer's own default). */
export interface MovedPick {
  readonly agent?: AgentRef;
  readonly model?: string;
  readonly effort?: Effort | 'auto';
}

/** What the conversation runs on now. */
export interface CarriedAgent {
  readonly runtime: string;
  readonly label: string;
  readonly model?: string;
  /** Its own effort (null: Auto picked there; none: Settings'). */
  readonly effort?: Effort | null;
}

/** The agents of the computer it goes to. */
export interface AgentsThere {
  readonly runtimes: readonly RuntimeChoice[];
  readonly models: readonly RuntimeModel[];
}

/** It goes on as `pick`, or its agent isn't there and one must be picked (`missing`: which one). */
export type Fit = { readonly pick: MovedPick } | { readonly missing: string };

const CLAUDE = 'claude';

export function fitThere(from: CarriedAgent, there: AgentsThere, defaultRuntime: string): Fit {
  const effort = from.effort === undefined ? {} : { effort: from.effort ?? ('auto' as const) };
  const ref: AgentRef = { runtime: from.runtime, label: from.label };
  // Its agents not read yet: that says nothing against this one.
  if (!there.runtimes.length) return { pick: { ...effort, agent: { ...ref, ...(from.model ? { model: from.model } : {}) } } };
  const choice = there.runtimes.find((r) => r.id === from.runtime);
  const name = from.runtime === LOCAL_RUNTIME ? (from.model ?? from.label) : from.label;
  if (!choice?.available) return { missing: name };
  const models = from.runtime === CLAUDE ? there.models : (choice.models ?? []);
  const known = from.model !== undefined && models.some((m) => m.value === from.model);
  // A local model is the agent itself: another one there is not the same.
  if (from.runtime === LOCAL_RUNTIME && !known) return { missing: name };
  const model = known ? { model: from.model! } : {};
  return { pick: { ...effort, ...(from.runtime === defaultRuntime ? model : { agent: { ...ref, ...model } }) } };
}

/** The agent to set once it's there (null: that computer's default, with its default model). */
export function agentOfPick(pick: MovedPick, there: Pick<AgentsThere, 'runtimes'>, defaultRuntime: string): AgentRef | null {
  if (pick.agent) return pick.agent;
  if (!pick.model) return null;
  return { runtime: defaultRuntime, label: there.runtimes.find((r) => r.id === defaultRuntime)?.label ?? defaultRuntime, model: pick.model };
}

/**
 * What you can pick there: only what that computer runs now, with its own default picked first
 * (else the first one it has). No options: nothing there can go on with it.
 */
export function choicesThere(there: AgentsThere, mine: AgentRef): { readonly options: readonly AgentOption[]; readonly first?: string } {
  const all = agentChoices(there.runtimes, there.models).filter((o) => !o.disabled);
  // A local model is the agent itself: "Local model" alone names none.
  const options = all.filter((o) => o.runtime !== LOCAL_RUNTIME || o.model);
  const has = (value: string): boolean => options.some((o) => o.value === value);
  const first = [choiceForAgent(mine), choiceForAgent({ runtime: mine.runtime, label: mine.label })].find(has) ?? options[0]?.value;
  return { options, ...(first === undefined ? {} : { first }) };
}

/** A choice of choicesThere as a pick: that computer's own agent with no model is just its default. */
export function pickOfChoice(value: string, there: Pick<AgentsThere, 'runtimes'>, defaultRuntime: string): MovedPick {
  const agent = agentForChoice(value, there.runtimes);
  return agent.runtime === defaultRuntime ? (agent.model ? { model: agent.model } : {}) : { agent };
}

/** The runtime a factory's Runs With is, and its local model when it is one. */
export function runtimeOfRunsWith(r: RunsWith, runners: FactoryView['runners']): { readonly runtime: string; readonly model?: string } | undefined {
  if (r.kind === 'mine') return { runtime: r.agent };
  if (r.kind === 'local') return { runtime: LOCAL_RUNTIME, model: r.model };
  const runner = runners.find((x) => x.id === r.id);
  if (runner?.kind === 'local') return { runtime: LOCAL_RUNTIME, model: runner.model };
  return runner?.kind === 'subscription' || runner?.kind === 'key' ? { runtime: runner.agent } : undefined;
}

/** Why it waits, in words. */
export const missingWords = (missing: string, place: string): string => `${missing} isn’t on ${place}: pick the agent to go on with`;
