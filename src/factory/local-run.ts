import type { LocalTarget } from '../agent/runtime/local.js';
import { type FactoryAgent, type Runner, type RunsWith, notRunningWhy, runsNow } from '../shared/factory.js';
import type { EndpointFormat } from '../shared/local-endpoints.js';
import { LOCAL_RUNTIME } from '../shared/local-endpoints.js';
import { RunsWithWait } from './runs-with.js';

/**
 * A factory item that runs on a local model (a member's pick of one, or a local runner of the
 * factory): the runtime it goes to and the endpoint, for the run host (core/agent-host.ts). It runs
 * the way a Mac runs a local model (agent/runtime/local.ts, local-any.ts): Claude Code, Codex or
 * OpenCode pointed at the endpoint, through the OpenAI translator when the endpoint speaks OpenAI's
 * format. No sign-in of anyone's and no subscription.
 *
 * Only an endpoint one of the factory's admins added as a runner runs: a pick naming any other
 * address is refused, so a member can't make the factory send requests where they like.
 */

/** Where a factory item's run goes, when it runs on a local model. */
export interface LocalRun {
  /** The runtime: 'local' (Claude Code on the endpoint), or 'codex' / 'opencode'. */
  readonly runtime: string;
  readonly target: LocalTarget;
}

const RUNTIME_OF: Readonly<Record<FactoryAgent, string>> = { claude: LOCAL_RUNTIME, codex: 'codex', opencode: 'opencode' };

/**
 * The format a runner's address speaks. An address that ends in a version (…/v1, as OpenAI's SDKs
 * take one: llama.cpp, vLLM, LM Studio) is OpenAI's; a bare one (Ollama's http://host:11434) is
 * Anthropic's, where Claude Code adds /v1/messages itself.
 */
export function runnerFormat(endpoint: string): EndpointFormat {
  return /\/v\d+[a-z]*\/*$/i.test(endpoint) ? 'openai' : 'anthropic';
}

const same = (a: string, b: string): boolean => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

type LocalRunner = Extract<Runner, { kind: 'local' }>;

/** A saved key for a runner's address on the factory (model-discovery.ts): only ever given to a run there. */
export type KeyOf = (endpoint: string) => string | undefined;

/** What a Lucebox's gateway adds to a run (BLG-1731): the model's limits, and its refusals in words. */
export type GatewayOf = (model: string) => Pick<LocalTarget, 'context' | 'output' | 'refused'>;

function targetOf(runner: LocalRunner, keyOf?: KeyOf, gatewayOf?: GatewayOf): LocalTarget {
  const key = keyOf?.(runner.endpoint);
  // Its key stays out of Claude Code, whose shell could print it: the bridge adds it.
  const gateway = runner.lucebox ? { pass: true as const, ...gatewayOf?.(runner.model) } : {};
  return { label: runner.label, baseUrl: runner.endpoint, model: runner.model, format: runnerFormat(runner.endpoint), ...(key ? { key } : {}), ...gateway };
}

/** Where people start and stop models: on a Lucebox its panel, never Beluga. */
const startIt = (runner: LocalRunner): string => (runner.cloud === 'model' ? '' : runner.lucebox ? `, or start ${runner.model} in the Lucebox panel` : `, or start ${runner.model} there`);

/** "Pick a or b", from what runs at the same address now. */
function pickOne(running: readonly LocalRunner[]): string {
  return running.length ? `Pick ${running.map((r) => r.model).join(' or ')}` : 'Pick another model';
}

/** Its server runs another model now, or none, and would answer as if it were this one (BLG-1729): the run doesn't start. */
function mustRun(runner: LocalRunner, locals: readonly LocalRunner[], factory: string): void {
  const why = notRunningWhy(runner, factory);
  const running = locals.filter((r) => same(r.endpoint, runner.endpoint) && runsNow(r));
  if (why) throw new RunsWithWait(`${runner.model}: ${why}. ${pickOne(running)}${startIt(runner)}.`);
}

/**
 * The local run a Runs With makes, or undefined when it isn't a local model. Throws RunsWithWait
 * when the local model it names isn't one of the factory's runners (removed, or never added).
 */
export function localRunOf(runsWith: RunsWith, runners: readonly Runner[], factory: string, keyOf?: KeyOf, gatewayOf?: GatewayOf): LocalRun | undefined {
  const locals = runners.filter((r): r is LocalRunner => r.kind === 'local');
  if (runsWith.kind === 'local') {
    const runner = locals.find((r) => same(r.endpoint, runsWith.endpoint) && r.model === runsWith.model);
    if (!runner) {
      const now = locals.filter((r) => same(r.endpoint, runsWith.endpoint) && runsNow(r));
      throw new RunsWithWait(now[0] ? `${runsWith.model} isn’t running on ${factory} now: ${now.map((r) => r.model).join(' and ')} ${now.length > 1 ? 'are' : 'is'}. ${pickOne(now)}${startIt({ ...now[0], model: runsWith.model })}.` : `${runsWith.model} isn’t one of ${factory}’s local models any more. Pick another one.`);
    }
    mustRun(runner, locals, factory);
    return { runtime: RUNTIME_OF[runsWith.agent ?? 'claude'], target: targetOf(runner, keyOf, gatewayOf) };
  }
  if (runsWith.kind !== 'factory') return undefined;
  const runner = locals.find((r) => r.id === runsWith.id);
  if (runner) mustRun(runner, locals, factory);
  return runner ? { runtime: LOCAL_RUNTIME, target: targetOf(runner, keyOf, gatewayOf) } : undefined;
}
