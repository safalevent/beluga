import type { AgentEventKind } from '../../protocol.js';
import { type DomainState, isRunning } from '../store.js';
import { handSourceOf, workingIn } from './facts.js';

/**
 * The settle an agent asks for with settle_chat, because its user said so. Its own turn still runs
 * then, so the chat settles when that run ends (service.ts). A request belongs to one run and lives
 * in memory only: a restart drops it, and no later run can spend it.
 */

/** The run that asked. `turn`: the request it answers now, another than `run` after a message joined the open run. */
export interface AskingRun {
  readonly run: string;
  readonly turn: string;
}

/** An agent reads these and tells its user. */
export const SETTLE_REFUSALS = {
  ended: 'This turn has ended already, so the chat cannot settle with it.',
  open: 'This chat waits for an approval or an answer from your user. It cannot settle now.',
  working: 'Other work runs or waits in this chat: a queued message, a thread, or another session. It cannot settle now. The user can settle it when that work ends.',
} as const;

/** Why the chat `channel` (its record is `key`) can't settle when this run ends. */
export function askRefusal(state: DomainState, key: string, channel: string, by: AskingRun): string | undefined {
  const ids = [by.run, by.turn];
  const own = state.log.filter((l) => l.type === 'agent' && l.channel === channel && ids.includes(l.requestId) && isRunning(l.status));
  if (!own.some((l) => l.type === 'agent' && l.requestId === by.run)) return SETTLE_REFUSALS.ended;
  if (waitsForYou(state, key)) return SETTLE_REFUSALS.open;
  return workingIn({ ...state, log: state.log.filter((l) => !own.includes(l)) }, key) ? SETTLE_REFUSALS.working : undefined;
}

/** What a run's event does to the request: the run that asked ends well (`end`), or something came between (`drop`). */
export function askedAfter(by: AskingRun, requestId: string, event: AgentEventKind): 'keep' | 'drop' | 'end' {
  if (requestId !== by.run && requestId !== by.turn) return isRunning(event) ? 'drop' : 'keep';
  if (event === 'error' || event === 'denied') return 'drop';
  return event === 'done' && requestId === by.run ? 'end' : 'keep';
}

/** The run ended: nothing else works in the chat, and nothing there waits for you, also not what a snooze hides. */
export const canSettleNow = (state: DomainState, key: string): boolean => !waitsForYou(state, key) && !workingIn(state, key);

function waitsForYou(state: DomainState, key: string): boolean {
  const hands = handSourceOf(state, key);
  return hands.openIds.length > 0 || hands.planStuck;
}
