import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import type { Location } from '@beluga/core/store.js';
import { isSentPath } from '@beluga/shared/scratch-dir.js';
import { useOwnerReadWhy } from '../../factory/item/use-factory-item.js';
import { useApi } from '../../lib/beluga.js';
import { everyWhileShown, pageShown } from '../../lib/window-active.js';
import { type Looked, ScratchLooks } from './scratch-looks.js';
import { type ScratchEntry, type ScratchTotal, withTemp } from './scratch-model.js';

/** The scratch folders on screen, as React hooks over their shared looks (scratch-looks.ts). */

/** A worktree's or chat's (`owner`: a friend's), or one of Your Mac's chats (`chat`: which; each has its own folder). */
export type ScratchOf = { readonly wsId: string; readonly owner?: string } | { readonly assistant: true; readonly chat?: string };

export const isMac = (of: ScratchOf): of is { readonly assistant: true; readonly chat?: string } => 'assistant' in of;
/** One key per folder, so a hook looks again when it's another one. */
export const keyOf = (of: ScratchOf): string => (isMac(of) ? `mac/${of.chat ?? ''}` : `${of.owner ?? ''}/${of.wsId}`);

const POLL_MS = 1200;
/** A friend's folder is asked over the link: less often, so looking at it costs their connection little. */
const FRIEND_POLL_MS = 5000;
const pollOf = (of: ScratchOf): number => (!isMac(of) && of.owner ? FRIEND_POLL_MS : POLL_MS);
export interface Listing {
  readonly root: string;
  readonly dir: string;
  /** The folder's, by their path from `root`, and what the agent saved in the temp folder, by their full path. */
  readonly files: readonly ScratchEntry[];
  readonly temp?: readonly ScratchEntry[];
  /** All it holds (not there from a friend's Beluga). */
  readonly total?: ScratchTotal;
  /** Where its files are read (Your Mac's; a worktree's is its own share). */
  readonly at?: Location;
}

type Api = ReturnType<typeof useApi>;

async function lookIn(api: Api, of: ScratchOf): Promise<Listing | undefined> {
  const list = await askFor(api, of);
  return list && withTemp(list);
}

function askFor(api: Api, of: ScratchOf): Promise<Listing | undefined> {
  if (isMac(of)) return of.chat ? api.assistant.scratch(of.chat) : api.assistant.scratch();
  return of.owner ? api.sharing.scratch(of.owner, of.wsId) : api.workspaces.scratch(of.wsId);
}

/** Another member's folder on a factory: never looked in. */
export const useNotYours = (of: ScratchOf | undefined): string | undefined => useOwnerReadWhy('workspaces.scratch', of && !isMac(of) && !of.owner ? of.wsId : undefined);

const signature = (l: Listing): string => `${l.dir}\n${l.total?.files}:${l.total?.bytes}\n${l.files.map((f) => `${f.path}:${f.mtime}:${f.size}`).join('|')}`;

/** Each computer's own looks: this Mac's folders and another computer's never mix. */
const looks = new WeakMap<Api, ScratchLooks<Listing>>();
function looksOf(api: Api): ScratchLooks<Listing> {
  const known = looks.get(api);
  if (known) return known;
  const made = new ScratchLooks<Listing>({ signature, repeat: everyWhileShown, canLook: pageShown });
  looks.set(api, made);
  return made;
}

/** What's on screen for a folder: its last listing, or null when there's nothing to wait for. */
const shownOf = (all: ScratchLooks<Listing>, key: string): Looked<Listing> => (all.failed(key) ? null : all.last(key));

const nothing = (): void => undefined;

/**
 * The folder's files, looked at again every moment while the window is in front. It changes only
 * when they do, and opens on the last listing there was.
 */
export function useScratch(of: ScratchOf): Looked<Listing> {
  const api = useApi();
  const notYours = useNotYours(of);
  const key = keyOf(of);
  const all = looksOf(api);
  const subscribe = useCallback((told: () => void) => (notYours ? nothing : all.watch(key, () => lookIn(api, of), pollOf(of), told)), [all, key, notYours]);
  return useSyncExternalStore(subscribe, () => (notYours ? null : shownOf(all, key)));
}

/** Why a folder on screen (useScratch) couldn't be looked in, while there's nothing of it to show. */
export function useScratchWhy(of: ScratchOf): string | undefined {
  const all = looksOf(useApi());
  return all.why(keyOf(of));
}

/** Several folders' files, in the order given; a folder not looked at yet is undefined. */
export function useScratchMany(folders: readonly { readonly of: ScratchOf }[]): readonly Looked<Listing>[] {
  const api = useApi();
  const all = looksOf(api);
  const key = folders.map((f) => keyOf(f.of)).join('|');
  const ofs = useMemo(() => folders.map((f) => f.of), [key]);
  const subscribe = useCallback(
    (told: () => void) => {
      const stops = ofs.map((of) => all.watch(keyOf(of), () => lookIn(api, of), pollOf(of), told));
      return () => stops.forEach((stop) => stop());
    },
    [all, ofs],
  );
  // The same list while no folder changed, so nothing is drawn again for it.
  const was = useRef<readonly Looked<Listing>[]>([]);
  return useSyncExternalStore(subscribe, () => {
    const next = ofs.map((of) => shownOf(all, keyOf(of)));
    if (next.length !== was.current.length || next.some((l, i) => l !== was.current[i])) was.current = next;
    return was.current;
  });
}

/** How often a new-file dot looks for something new (while the window is in front). */
const NEWEST_MS = 4000;

/** When Claude last saved something to this scratch folder (0: nothing there; undefined: not looked yet). */
export function useScratchNewest(of: ScratchOf | undefined): number | undefined {
  const api = useApi();
  const notYours = useNotYours(of);
  const key = of && !notYours ? keyOf(of) : undefined;
  const all = looksOf(api);
  const subscribe = useCallback((told: () => void) => (of && key !== undefined ? all.watch(key, () => lookIn(api, of), NEWEST_MS, told) : nothing), [all, key]);
  const list = useSyncExternalStore(subscribe, () => (key === undefined ? undefined : all.last(key)));
  return useMemo(() => (list === undefined ? undefined : Math.max(0, ...(list?.files ?? []).filter((f) => !isSentPath(f.path)).map((f) => f.mtime))), [list]);
}
