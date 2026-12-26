import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { isBusy, subscribeBusy } from './ws-busy-model.js';

export { whileBusy } from './ws-busy-model.js';

/** Which of these worktrees have a step under way. */
export function useBusyAmong(ids: readonly string[]): ReadonlySet<string> {
  const key = ids.join('\n');
  const busy = useSyncExternalStore(
    subscribeBusy,
    useCallback(() => key.split('\n').filter(isBusy).join('\n'), [key]),
  );
  return useMemo(() => new Set(busy.split('\n')), [busy]);
}

/** This worktree's git or GitHub step is under way (see ws-busy-model.ts). */
export function useWsBusy(wsId: string): boolean {
  return useSyncExternalStore(
    subscribeBusy,
    useCallback(() => isBusy(wsId), [wsId]),
  );
}
