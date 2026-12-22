import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A member's turn that Beluga itself goes on with (BLG-1701): work_in_project ends the turn and
 * starts the next one in the same chat, for the same member. Said by the host as it hands the work
 * on, good for one request in that chat: an agent's process may outlive the turn that started it, so
 * nothing else it sets going later passes for that member's.
 */

interface Turn {
  readonly member: string;
  readonly channel: string;
}

const handed = new AsyncLocalStorage<Turn>();
const spent = new WeakSet<Turn>();

export const goesOnFor = <T>(member: string | undefined, channel: string, work: () => T): T => (member ? handed.run({ member, channel }, work) : handed.exit(work));

/** The member the request now being made in `channel` goes on for, once. */
export function takeGoesOn(channel: string): string | undefined {
  const turn = handed.getStore();
  if (!turn || turn.channel !== channel || spent.has(turn)) return undefined;
  spent.add(turn);
  return turn.member;
}
