import type { Sorting } from '../../shared/sorting.js';
import type { Action, DomainState } from '../store.js';
import { muteKeys } from './facts.js';
import { triageKey } from './model.js';

/**
 * On a factory, a chat its owner let members in to is sorted by each of them for themselves: the
 * owner's record is in `triage`, everyone else's in `guestTriage`, by member. A member's app is sent
 * its own over the owner's in `triage`, so it reads one record per chat, whoever's chat it is.
 */

/** Who works in which chat on this factory, and how each sorts theirs. */
export interface TriageGuests {
  /** Each chat's and worktree's people by its id: its owner, and whom they let in. Archived ones too; none for one that isn't here. */
  readonly people: () => ReadonlyMap<string, readonly string[]>;
  /** Whether this member's app is sent this chat. */
  readonly sees: (peer: string, id: string) => boolean;
  readonly sortingFor: (peer: string) => Sorting;
  /** The member whose call runs now; undefined: the factory itself. */
  readonly asker: () => string | undefined;
  /** The member whose turn runs in a conversation. */
  readonly turnOf: (channel: string) => string | undefined;
}

type Records = Pick<DomainState, 'triage' | 'guestTriage'>;

/** The state with this member's own records in `triage`, and nobody else's beside them. */
export function triageAsMember<S extends Records>(state: S, peer: string | undefined): S {
  const theirs = peer === undefined ? undefined : state.guestTriage[peer];
  return { ...state, triage: theirs ? { ...state.triage, ...theirs } : state.triage, guestTriage: {} };
}

/**
 * The same, for what is said about one conversation: a thread whose chat they can't see has a record
 * of its own for them, where the state here looks under that chat.
 */
export function triageInChat(state: DomainState, peer: string, channel: string | undefined): DomainState {
  const seen = triageAsMember(state, peer);
  const theirs = state.guestTriage[peer];
  const key = channel === undefined ? undefined : triageKey(state, channel);
  const alone = key === undefined || theirs?.[key] ? undefined : theirs?.[channel!];
  // Every record a mute is read from (a plan's home too): the owner's isn't theirs.
  return alone ? { ...seen, triage: { ...seen.triage, ...Object.fromEntries(muteKeys(state, channel!).map((k) => [k, alone])) } } : seen;
}

/**
 * A record's change as this member's app gets it (`state`: after it): their own record as it is now,
 * whoever's changed. It is always sent, as each action's number is the next one.
 */
export function triageActionAsMember(state: Records, action: Action, peer: string | undefined): Action {
  if (action.type !== 'triage_set') return action;
  const { member: _whose, record: _said, ...rest } = action;
  const record = (peer === undefined ? undefined : state.guestTriage[peer]?.[action.channel]) ?? state.triage[action.channel];
  return { ...rest, ...(record ? { record } : {}) };
}
