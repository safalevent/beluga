import type { AgentRef } from '@beluga/protocol.js';
import { AGENTS, type FactoryAgent, type FactoryView, type RunsWith, notRunningWhy } from '@beluga/shared/factory.js';
import { LOCAL_RUNTIME, parseLocalModel } from '@beluga/shared/local-endpoints.js';

/**
 * The Runs With choices on a factory (BLG-1529): your own sign-ins there, the factory's own
 * subscriptions and keys, and each local model on it. One that can't run says why. Pure.
 */

export interface RunsWithChoice {
  readonly key: string;
  readonly label: string;
  /** Which of the four kinds: your sign-in, its subscription, its key, a local model. */
  readonly group: 'mine' | 'subscription' | 'key' | 'local';
  readonly runsWith: RunsWith;
  /** Why it can't run now (greyed with this). */
  readonly why?: string;
}

const AGENT_WORDS: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

export const keyOf = (r: RunsWith): string => (r.kind === 'mine' ? `mine:${r.agent}` : r.kind === 'factory' ? `factory:${r.id}` : `local:${r.endpoint}:${r.model}`);

export function runsWithChoices(view: Pick<FactoryView, 'name' | 'you' | 'runners'>): RunsWithChoice[] {
  const mine = AGENTS.map((agent): RunsWithChoice => {
    const runsWith = { kind: 'mine', agent } as const;
    const signedIn = view.you.signIns.includes(agent);
    return { key: keyOf(runsWith), label: `My ${AGENT_WORDS[agent]}`, group: 'mine', runsWith, ...(signedIn ? {} : { why: 'Not signed in there' }) };
  });
  // The factory's GitHub sign-in is for clones, not an agent: never a Runs With.
  const own = view.runners.flatMap((r): RunsWithChoice[] => {
    if (r.kind === 'github') return [];
    if (r.kind === 'local') {
      const runsWith = { kind: 'local', endpoint: r.endpoint, model: r.model } as const;
      const why = notRunningWhy(r, view.name);
      return [{ key: keyOf(runsWith), label: r.label, group: 'local', runsWith, ...(why ? { why } : {}) }];
    }
    const runsWith = { kind: 'factory', id: r.id } as const;
    const out = r.kind === 'subscription' && r.signedIn === false;
    return [{ key: keyOf(runsWith), label: r.label, group: r.kind, runsWith, ...(out ? { why: 'Not signed in there' } : {}) }];
  });
  return [...mine, ...own];
}

/** What a chat or worktree there runs with, as the picker lists it: a local runner picked by its id is its model's row. */
export function asPicked(view: Pick<FactoryView, 'runners'>, r: RunsWith | undefined): RunsWith | undefined {
  const runner = r?.kind === 'factory' ? view.runners.find((x) => x.id === r.id) : undefined;
  return runner?.kind === 'local' ? { kind: 'local', endpoint: runner.endpoint, model: runner.model } : r;
}

/** What new work runs with when nothing was chosen: your first sign-in there, else the factory's first own. */
export function defaultChoice(choices: readonly RunsWithChoice[]): RunsWithChoice | undefined {
  return choices.find((c) => c.group === 'mine' && !c.why) ?? choices.find((c) => c.group !== 'mine' && !c.why);
}

const LOCAL_KEY = /^local:(https?:\/\/[^/:]+(?::\d+)?(?:\/[^:]*)?):(.+)$/;

/** A kept pick of a local model the factory doesn't list now: still that model, said as not there. */
function goneLocal(stored: string): RunsWithChoice | undefined {
  const [, endpoint, model] = LOCAL_KEY.exec(stored) ?? [];
  return endpoint && model ? { key: stored, label: model, group: 'local', runsWith: { kind: 'local', endpoint, model }, why: 'Not running there now' } : undefined;
}

/**
 * What new work on this factory runs with: the pick kept for it, else the default. A pick that can't
 * run now stays the pick, and the work says why it waits: falling back would run it on your own
 * Claude, which you didn't pick.
 */
export function chosenChoice(choices: readonly RunsWithChoice[], stored: string | null): RunsWithChoice | undefined {
  return choices.find((c) => c.key === stored) ?? (stored ? goneLocal(stored) : undefined) ?? defaultChoice(choices);
}

/** What a page for new work picked: another runtime's agent, or your agent's model. */
export interface NewWorkPick {
  readonly agent?: AgentRef;
  readonly model?: string;
}

/**
 * New work's pick as the factory can run it. A local model picked from this computer's own list
 * ("lucebox-s-models/qwen3.8-flash-next") means nothing there: it is the factory's own model of that
 * name, and it is never sent as it is, or the factory's Claude would get the work. `chosen`: the
 * account picked for the factory; a local model picked there wins. Throws when the factory doesn't have the model.
 */
export function pickThere<P extends NewWorkPick>(view: Pick<FactoryView, 'name' | 'runners'>, pick: P, chosen: RunsWith | undefined): { readonly pick: P; readonly runsWith?: RunsWith } {
  const value = pick.agent ? (pick.agent.runtime === LOCAL_RUNTIME ? pick.agent.model : undefined) : pick.model;
  const model = parseLocalModel(value)?.model;
  const kept = chosen ? { runsWith: chosen } : {};
  const mine = pick.agent?.runtime === LOCAL_RUNTIME;
  const there = view.runners.filter((r) => r.kind === 'local').find((r) => r.model === model);
  if (!mine && !there) return { pick, ...kept };
  const { agent: _agent, model: _model, ...rest } = pick;
  const clean = rest as P;
  if (asPicked(view, chosen)?.kind === 'local' || !model) return { pick: clean, ...kept };
  if (!there) throw new Error(`${view.name} doesn’t have ${model}. Pick one of its own models in the model selector, under On ${view.name}`);
  return { pick: clean, runsWith: { kind: 'local', endpoint: there.endpoint, model: there.model } };
}
