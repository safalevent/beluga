import { modelName } from '@beluga/shared/agent-label.js';
import type { FactoryItem, FactoryView, ItemPick, RanOn } from '@beluga/shared/factory.js';
import { withPick } from '@beluga/shared/item-pick.js';
import { runtimeOfRunsWith } from '../../machines/moved-agent.js';

/**
 * Each member's own model and account in a chat on a factory, as the screens show them (BLG-1766).
 * The chat's record holds the pick of whoever's turn it was last, so the box shows yours from the
 * factory's view instead. Pure.
 */

/** The state with your own pick on this chat, for the model selector. The same object when the record holds it already. */
export const withMyPick = <S extends Parameters<typeof withPick>[0]>(state: S, item: FactoryItem | undefined, you: string | undefined): S =>
  item && item.by !== you ? withPick(state, item.item.id, item.yours) : state;

const AGENT_WORDS: Readonly<Record<string, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

/** "Opus 5.6 on their own Claude account", "Codex on build-box’s own account", "qwen3 on build-box". `last`: the model that answered last, when none was picked. */
export function pickWords(pick: ItemPick, factory: Pick<FactoryView, 'name' | 'runners'>, last?: string): string {
  const runs = pick.runsWith && runtimeOfRunsWith(pick.runsWith, factory.runners);
  if (runs?.model) return `${runs.model} on ${factory.name}`;
  const agent = AGENT_WORDS[runs?.runtime ?? pick.agent?.runtime ?? 'claude'] ?? pick.agent?.label ?? 'Claude';
  const model = pick.model ?? pick.agent?.model ?? last;
  const what = model ? modelName(model) : `${agent}’s default model`;
  return pick.runsWith?.kind === 'mine' ? `${what} on their own ${agent} account` : `${what} on ${factory.name}’s own account`;
}

/** What an answer ran on, beside its name: "Opus 5.6 · your account". */
export function ranWords(ran: RanOn, factory: Pick<FactoryView, 'name' | 'members'>, you: string | undefined): string {
  const who = factory.members.find((m) => m.peerId === ran.by)?.name;
  const account = ran.account === 'local' ? `on ${factory.name}` : ran.account === 'factory' ? `${factory.name}’s account` : ran.by === you ? 'your account' : who ? `${who}’s account` : 'a member’s account';
  return [ran.model ? (ran.account === 'local' ? ran.model : modelName(ran.model)) : undefined, account].filter(Boolean).join(' · ');
}
