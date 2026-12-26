import type { AppState } from '../store.js';
import { subscribedModels } from '../../shared/subscriptions.js';
import { EFFORTS } from '../../shared/settings-schema.js';
import type { Bot, ClaudeStep, ModelChoice, Sentinel } from './model.js';

/**
 * What a sentinel thinks with (docs/sentinel-bots.md, What it thinks with): the agent, model and
 * effort for its own thoughts and for its work. What it talks with is picked in its chat, as in any
 * other. Nothing chosen: as its chat, else as Beluga. Only you choose, by a click or by saying so.
 */

/** A choice as somebody says it: the agent and the model by name. */
export interface NamedChoice {
  readonly agent?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
}

export const isChoice = (c: ModelChoice | undefined): c is ModelChoice => Boolean(c && (c.runtime || c.model || c.effort || c.runsWith));

/** Its choices, with nothing in it that says nothing. */
export function mindsOf(minds: Bot['minds']): Bot['minds'] {
  const kept = { ...(isChoice(minds?.thoughts) ? { thoughts: minds.thoughts } : {}), ...(isChoice(minds?.work) ? { work: minds.work } : {}) };
  return kept.thoughts || kept.work ? kept : undefined;
}

/** Beluga's own default, for when what was chosen can't run now. */
const ELSE_DEFAULT: readonly ModelChoice[] = [{}];

/** The fields its thinking step gets: what you chose for its thoughts, else nothing (its chat's pick, then Beluga's). */
export function thoughtFields(bot: Pick<Bot, 'minds'>): Partial<Pick<ClaudeStep, 'runtime' | 'model' | 'effort' | 'runsWith' | 'fallbacks'>> {
  const own = bot.minds?.thoughts;
  return isChoice(own) ? { ...own, fallbacks: ELSE_DEFAULT } : {};
}

/** A step of its work that names no agent or model of its own: on what you chose for its work, and on Beluga's default when that is gone. */
export function withWork(step: ClaudeStep, s: Pick<Sentinel, 'bot'>): ClaudeStep {
  const own = s.bot?.minds?.work;
  if (!isChoice(own) || step.runtime || step.model || step.runsWith) return step;
  return { ...step, ...own, ...(step.effort ? { effort: step.effort } : {}), fallbacks: [...(step.fallbacks ?? []), ...ELSE_DEFAULT] };
}

/** The choice with what somebody says changed: an effort alone keeps the model it had. */
export const withNamed = (had: ModelChoice | undefined, named: NamedChoice, st: Models, mine: string): ModelChoice => {
  const next = choiceNamed(st, named, mine);
  return next.runtime || next.model ? next : { ...had, ...next };
};

type Models = Pick<AppState, 'prefs' | 'runtimes' | 'models'> & Parameters<typeof subscribedModels>[0];
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What somebody named, as Beluga knows it (`mine`: your own agent); throws, with what there is, when it isn't here. */
export function choiceNamed(st: Models, named: NamedChoice, mine: string): ModelChoice {
  const there = st.runtimes.filter((r) => r.available);
  const modelsOf = (id: string) => (subscribedModels(st, {}, id) ?? (id === 'claude' ? st.models : st.runtimes.find((r) => r.id === id)?.models) ?? []).filter((m) => m.value);
  const agent = named.agent && (there.find((r) => same(r.id, named.agent!) || same(r.label, named.agent!)) ?? (same(named.agent, 'claude') ? { id: 'claude', label: 'Claude' } : undefined));
  if (named.agent && !agent) throw new Error(`There is no agent called ${named.agent} here. There is: ${there.map((r) => r.id).join(', ') || 'claude'}`);
  const find = (id: string) => modelsOf(id).find((m) => same(m.value, named.model!) || same(m.label, named.model!)) ?? modelsOf(id).find((m) => m.label.toLowerCase().includes(named.model!.trim().toLowerCase()));
  // A model without its agent: your agent's, else whoever has one by that name.
  const runtime = agent ? agent.id : named.model ? [mine, ...there.map((r) => r.id)].find((id) => find(id)) : undefined;
  const model = named.model && runtime ? find(runtime) : undefined;
  if (named.model && !model) throw new Error(`There is no model called ${named.model} here. There is: ${(agent ? [agent.id] : [mine, ...there.map((r) => r.id).filter((id) => id !== mine)]).flatMap((id) => modelsOf(id).map((m) => `${m.value} (${id})`)).slice(0, 40).join(', ') || 'only the default'}`);
  const levels = model?.efforts ?? EFFORTS;
  if (named.effort && named.effort !== 'auto' && !levels.includes(named.effort as never)) throw new Error(`${model?.label ?? 'It'} has no effort ${named.effort}. There is: ${['auto', ...levels].join(', ')}`);
  return { ...(runtime ? { runtime } : {}), ...(model ? { model: model.value } : {}), ...(named.effort ? { effort: named.effort } : {}) };
}
