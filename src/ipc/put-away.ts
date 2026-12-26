import { neededNow, waitingNeeds } from '../companion/needs-you.js';
import type { NeedsYou } from '../companion/protocol.js';
import { saveDismissedNeeds, withDismissed } from '../core/dismissed-needs.js';
import type { Session } from '../core/session.js';
import { TeamAssign } from '../core/team/assign.js';
import { teamOf } from '../core/team/launch.js';
import { giverOfNeed } from '../core/team/model.js';

/**
 * Take needs-you items off every list without answering them (Dismiss, Got It, Clear All). The tasks
 * a teammate gave you are marked seen instead of remembered by id: theirs is one item whose id stays,
 * and the next task they give must show.
 */
export function putAway(s: Session, needIds: readonly string[]): void {
  const givers = needIds.flatMap((id) => giverOfNeed(id) ?? []);
  for (const giver of givers) teamOf(s)?.part(TeamAssign).ackFrom(giver);
  const rest = needIds.filter((id) => giverOfNeed(id) === undefined);
  if (!rest.length) return;
  const state = s.store.getState();
  const ids = withDismissed(state.dismissedNeeds, rest, new Set(waitingNeeds(state).map((n) => n.id)));
  s.store.dispatch({ type: 'needs_dismissed', ids });
  saveDismissedNeeds(ids);
}

/** The items on the bell now that `which` picks, put away. */
export function putAwayAll(s: Session, which: (n: NeedsYou) => boolean): void {
  putAway(s, neededNow(s.store.getState()).filter(which).map((n) => n.id));
}
