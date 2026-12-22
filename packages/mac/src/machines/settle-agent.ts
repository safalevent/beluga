import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { FactoryView, RunsWith } from '@beluga/shared/factory.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import { myModel, myRuntime } from '../chat/my-agent.js';
import { runsWithNow } from '../factory/item/take-over.js';
import { type CarriedAgent, type Fit, type MovedPick, agentOfPick, fitThere, runtimeOfRunsWith } from './moved-agent.js';

/** Reads and sets the agent of work that moves between computers (moved-agent.ts has the rule). */

type Agents = Pick<ReturnType<SocketClient['store']['getState']>, 'prefs' | 'runtimes'>;

/** What `ws` runs on now. On a factory that is its Runs With: its record names no agent for a local model there. */
export function carriedAgent(ws: Workspace, st: Agents, factory: FactoryView | undefined): CarriedAgent {
  const effort = ws.effort === undefined ? {} : { effort: ws.effort };
  const item = factory?.items.find((it) => it.item.id === ws.id);
  const runsWith = factory && item ? (item.runsWith ?? runsWithNow(factory, item)) : undefined;
  const there = factory && runsWith ? runtimeOfRunsWith(runsWith, factory.runners) : undefined;
  const mine = myRuntime(st.prefs);
  const runtime = there?.runtime ?? ws.agent?.runtime ?? mine;
  const own = ws.agent === undefined || ws.agent.runtime === runtime ? (ws.model ?? ws.agent?.model) : undefined;
  const model = there?.model ?? own ?? (runtime === mine ? myModel(st.prefs) || undefined : undefined);
  const label = st.runtimes.find((r) => r.id === runtime)?.label ?? ws.agent?.label ?? runtime;
  return { runtime, label, ...(model ? { model } : {}), ...effort };
}

/** Can it go on as it is on the computer `to` is of? */
export const fitOn = (carried: CarriedAgent, to: SocketClient): Fit => {
  const st = to.store.getState();
  return fitThere(carried, st, myRuntime(st.prefs));
};

/** Sets its agent there, before your message goes. Quiet: the new agent gets the conversation with that message. */
export async function settleAgent(to: SocketClient, made: string, pick: MovedPick, read: SocketClient = to): Promise<void> {
  const st = read.store.getState();
  const channel = `ws:${made}`;
  await to.call('workbench.setAgent', channel, agentOfPick(pick, st, myRuntime(st.prefs)), 'quiet');
  if (pick.effort) await to.call('workbench.setEffort', channel, pick.effort);
}

/** On a factory its Runs With says the agent: the record follows it (a local model needs none). */
export function pickOnFactory(runsWith: RunsWith | undefined, picked: MovedPick | undefined, factory: FactoryView, home: SocketClient): MovedPick | undefined {
  const runs = runsWith && runtimeOfRunsWith(runsWith, factory.runners);
  if (!runs || runs.model) return undefined;
  const st = home.store.getState();
  const mine = picked && (picked.agent?.runtime ?? myRuntime(st.prefs));
  if (picked && mine === runs.runtime) return picked;
  return { ...(picked?.effort ? { effort: picked.effort } : {}), agent: { runtime: runs.runtime, label: st.runtimes.find((r) => r.id === runs.runtime)?.label ?? runs.runtime } };
}
