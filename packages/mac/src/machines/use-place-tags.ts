import { useMemo, useRef, useSyncExternalStore } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { type NamesState, takenNames } from '@beluga/core/taken-names.js';
import { type PlaceTag, placeTags } from '@beluga/shared/place-mentions.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { usePlaces } from './places.js';

/** Each set of names once: every message on screen asks for the same ones. */
const known = new WeakMap<object, { readonly of: NamesState; readonly names: readonly string[] }>();
function namesOf(of: NamesState): readonly string[] {
  const had = known.get(of.projects);
  if (had && had.of.selfId === of.selfId && had.of.peers === of.peers && had.of.friends === of.friends) return had.names;
  const names = takenNames(of);
  known.set(of.projects, { of, names });
  return names;
}

/**
 * The places "@" can name (the place model, places.ts), each with its tag. The names of people,
 * projects and worktrees come first: those where the chat runs, and those on this computer, whose
 * daemon reads the tags again when the message is sent (machines/mentioned-places.ts).
 */
export function usePlaceTags(): readonly PlaceTag[] {
  const { home } = useBeluga();
  const places = usePlaces();
  const projects = useApp((st) => st.projects);
  const peers = useApp((st) => st.peers);
  const friends = useApp((st) => st.network.friends);
  const selfId = useApp((st) => st.selfId);
  const homeSelf = home.store.getState().selfId;
  const own = <T,>(pick: (st: AppState) => T): T => pick(home.store.getState());
  const homeProjects = useSyncExternalStore(home.store.subscribe, () => own((st) => st.projects));
  const homePeers = useSyncExternalStore(home.store.subscribe, () => own((st) => st.peers));
  const homeFriends = useSyncExternalStore(home.store.subscribe, () => own((st) => st.network.friends));
  const next = useMemo(
    () => placeTags(places, [...namesOf({ selfId, projects, peers, friends }), ...namesOf({ selfId: homeSelf, projects: homeProjects, peers: homePeers, friends: homeFriends })]),
    [places, selfId, homeSelf, projects, peers, friends, homeProjects, homePeers, homeFriends],
  );
  // The computers are asked again every few seconds: the same answer keeps the same tags, so no message is read again for it.
  const kept = useRef(next);
  if (!sameDeep(kept.current, next)) kept.current = next;
  return kept.current;
}

/** The ones a box offers: not the computer its chat runs on (`chatOn`; undefined: this one). */
export const offeredPlaces = (tags: readonly PlaceTag[], chatOn: string | undefined): PlaceTag[] =>
  tags.filter(({ place }) => (chatOn ? place.id !== chatOn && !place.factoryId?.startsWith(chatOn) : place.kind !== 'here'));
