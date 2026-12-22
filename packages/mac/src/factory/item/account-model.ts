import { AGENTS, type AccountSide, type AgentAccounts, type FactoryAgent, type FactoryView, type RunsWith, cloudNote, notRunningWhy } from '../../../../../src/shared/factory.js';
import { keyOf } from './runs-with-model.js';

/**
 * Whose account a model runs on, on a factory (BLG-1589), as the model selector lists it: each
 * agent's models under Mine (your own sign-in there) and under the factory's own subscription or key,
 * and the factory's local models in a group of their own. A group that can't run stays listed, greyed,
 * with why. Only your own sign-in and the factory's own accounts are offered: never another member's.
 * A selector row maps to a RunsWith and back (pure; tests/factory-model-account.test.ts).
 */

export interface AccountGroup {
  /** The pick's key as kept per factory (runs-with-pick.ts): `mine:claude`, `factory:<id>`, `local:<endpoint>:<model>`. */
  readonly key: string;
  readonly account: 'mine' | 'factory' | 'local';
  /** The selector's group header: "Mine", "build-box’s Claude Max", "On build-box". */
  readonly label: string;
  readonly runsWith: RunsWith;
  /** Why it can't run (greyed with this). */
  readonly why?: string;
  /** What to know before picking it: it may send work to the cloud (a Lucebox, BLG-1731). */
  readonly note?: string;
  /** What fixes it: your sign-in there. */
  readonly signIn?: boolean;
}

export const AGENT_OF: Readonly<Record<string, FactoryAgent>> = Object.fromEntries(AGENTS.map((a) => [a, a]));

const AGENT_WORDS: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

/** An agent's account groups on a factory: Mine, then each of the factory's own (or why it has none). */
export function accountGroups(view: Pick<FactoryView, 'name' | 'you' | 'runners'>, agent: FactoryAgent): AccountGroup[] {
  const mine: RunsWith = { kind: 'mine', agent };
  const signedIn = view.you.signIns.includes(agent);
  const own = view.runners.flatMap((r): AccountGroup[] => {
    if ((r.kind !== 'subscription' && r.kind !== 'key') || r.agent !== agent) return [];
    const runsWith: RunsWith = { kind: 'factory', id: r.id };
    const out = r.kind === 'subscription' && r.signedIn === false;
    return [{ key: keyOf(runsWith), account: 'factory', label: r.label, runsWith, ...(out ? { why: `Not signed in on ${view.name}` } : {}) }];
  });
  return [
    { key: keyOf(mine), account: 'mine', label: 'Mine', runsWith: mine, ...(signedIn ? {} : { why: `Not signed in on ${view.name}`, signIn: true }) },
    ...(own.length ? own : [{ key: `factory:none:${agent}`, account: 'factory' as const, label: `${view.name}’s`, runsWith: { kind: 'factory' as const, id: 'none' }, why: `${view.name} has no ${AGENT_WORDS[agent]} of its own` }]),
  ];
}

/** The factory's local models, each its own row in one group "On build-box". */
export function localRows(view: Pick<FactoryView, 'name' | 'runners'>): AccountGroup[] {
  return view.runners.flatMap((r): AccountGroup[] => {
    if (r.kind !== 'local') return [];
    const runsWith: RunsWith = { kind: 'local', endpoint: r.endpoint, model: r.model };
    const why = notRunningWhy(r, view.name);
    const note = cloudNote(r);
    return [{ key: keyOf(runsWith), account: 'local', label: r.model, runsWith, ...(why ? { why } : {}), ...(note ? { note } : {}) }];
  });
}

/** What a selector row runs with: its group's account. A greyed group runs with nothing. */
export const runsWithOfRow = (group: AccountGroup): RunsWith | undefined => (group.why ? undefined : group.runsWith);

/** Where a RunsWith sits in the selector: its agent (none for a local model) and its group's key. Unknown: undefined. */
export function rowOfRunsWith(view: Pick<FactoryView, 'name' | 'you' | 'runners'>, runsWith: RunsWith): { readonly agent?: FactoryAgent; readonly key: string } | undefined {
  if (runsWith.kind === 'local') {
    const row = localRows(view).find((g) => g.key === keyOf(runsWith));
    return row ? { key: row.key } : undefined;
  }
  if (runsWith.kind === 'mine') return { agent: runsWith.agent, key: keyOf(runsWith) };
  const runner = view.runners.find((r) => r.id === runsWith.id);
  return runner && (runner.kind === 'subscription' || runner.kind === 'key') ? { agent: runner.agent, key: keyOf(runsWith) } : undefined;
}

/**
 * Per agent, your account there and the factory's own (BLG-1647), as the Accounts section lists
 * them. An older factory doesn't send them: read from your sign-ins and its main runners.
 */
export function accountsOf(view: Pick<FactoryView, 'you' | 'runners'>): AgentAccounts[] {
  if (view.you.accounts) return view.you.accounts;
  return (['claude', 'codex'] as const).map((agent): AgentAccounts => {
    const main = view.runners.find((r) => r.kind === 'subscription' && r.id === `${agent}:main`);
    const factory: AccountSide | undefined =
      main?.kind === 'subscription' ? { label: `The factory’s ${AGENT_WORDS[agent]}`, ...(main.signedIn !== undefined ? { signedIn: main.signedIn } : {}), ...(main.account ? { account: main.account } : {}) } : undefined;
    return { agent, ...(view.you.signIns.includes(agent) ? { mine: { label: `Your ${AGENT_WORDS[agent]}` } } : {}), ...(factory ? { factory } : {}) };
  });
}

/** One account's line: whose, and as whom it's signed in ("Signed in as k•••@example.com"). */
export function accountLine(side: AccountSide | undefined): string {
  if (!side || side.signedIn === false) return 'Not signed in';
  return side.account ? `Signed in as ${side.account}` : 'Signed in';
}

/** The account a run with `runsWith` uses, by its name when the factory said it; undefined: not one of its accounts. */
function accountOf(view: Pick<FactoryView, 'you' | 'runners'>, runsWith: RunsWith): AccountSide | undefined {
  if (runsWith.kind === 'local') return undefined;
  if (runsWith.kind === 'mine') return accountsOf(view).find((a) => a.agent === runsWith.agent)?.mine;
  const [agent, id] = runsWith.id.split(':');
  if (id === 'main') return accountsOf(view).find((a) => a.agent === agent)?.factory;
  const runner = view.runners.find((r) => r.id === runsWith.id);
  return runner?.kind === 'subscription' ? { label: runner.label, ...(runner.account ? { account: runner.account } : {}) } : undefined;
}

/**
 * The chip's account (BLG-1647): yours (your avatar) or the factory's (its mark); `name` is what the
 * chip says ("Yours · a•••@example.com", "build-box’s · k•••@example.com"), `words` its tooltip.
 */
export function accountWords(view: Pick<FactoryView, 'name' | 'you' | 'runners'>, runsWith: RunsWith | undefined): { readonly mine: boolean; readonly name: string; readonly words: string } | undefined {
  if (!runsWith) return undefined;
  if (runsWith.kind === 'local') return { mine: false, name: `${view.name}’s`, words: `${runsWith.model} on ${view.name}: no account` };
  const side = accountOf(view, runsWith);
  const as = side?.account ? ` · ${side.account}` : '';
  if (runsWith.kind === 'mine') return { mine: true, name: `Yours${as}`, words: `Your own ${AGENT_WORDS[runsWith.agent]} account on ${view.name}${as ? `: ${side!.account}` : ''}` };
  const label = side?.label ?? view.runners.find((r) => r.id === runsWith.id)?.label ?? `${view.name}’s own`;
  return { mine: false, name: `${view.name}’s${as}`, words: `${label}, the factory’s own account${as ? `: ${side!.account}` : ''}` };
}
