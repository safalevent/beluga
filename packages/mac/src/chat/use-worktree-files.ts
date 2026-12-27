import { useEffect, useState } from 'react';
import type { FileNames } from '@beluga/core/workspace-files.js';
import { useApi, useScopedKey } from '../lib/beluga.js';

/** A list this fresh isn't read again (a file just made shows the next time you type "@"). */
const FRESH_MS = 5_000;
/** A very big list is some MB to read again: less often. */
const freshFor = (list: FileNames): number => (list.files.length > 50_000 ? 60_000 : FRESH_MS);
/** The last worktree's only: a big one's list is a few MB. */
let kept: { readonly key: string; readonly at: number; readonly list: FileNames } | undefined;

/** Every file of a worktree, read once when an "@" starts (`want`); the last list read shows meanwhile. */
export function useWorktreeFiles(wsId: string | undefined, want: boolean): FileNames | undefined {
  const api = useApi();
  const key = useScopedKey(wsId ?? '');
  const [loaded, setLoaded] = useState(kept);
  useEffect(() => {
    if (!wsId || !want) return;
    if (kept?.key === key) {
      setLoaded(kept);
      if (Date.now() - kept.at < freshFor(kept.list)) return;
    }
    let live = true;
    api.files.listNames(wsId).then(
      (list) => {
        kept = { key, at: Date.now(), list };
        if (live) setLoaded(kept);
      },
      // An older Beluga on that computer: only the folder being typed is offered.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, wsId, want, key]);
  return wsId && loaded?.key === key ? loaded.list : undefined;
}
