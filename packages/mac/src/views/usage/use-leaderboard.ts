import { useCallback, useEffect, useState } from 'react';
import type { BoardRange, LeaderboardView } from '@beluga/shared/leaderboard.js';
import { useApi } from '../../lib/beluga.js';
import { useClock } from '../../lib/window-active.js';

/** What the leaderboard and the dictation section share: friends' numbers, asked for once, and their ranges. */

const REFRESH_MS = 60_000;

export interface GotBoard {
  /** Undefined until the daemon answers. */
  readonly view: LeaderboardView | undefined;
  readonly at: number;
}

export const BOARD_RANGES: ReadonlyArray<{ value: BoardRange; label: string; hint: string }> = [
  { value: 'week', label: 'Week', hint: 'The last 7 days' },
  { value: 'month', label: 'Month', hint: 'The last 30 days' },
  { value: 'year', label: 'Year', hint: 'The last 52 weeks' },
];

/** Everyone's numbers from the daemon, asked for when the tab opens and every minute while it's open. */
export function useLeaderboard(): GotBoard {
  const api = useApi();
  const [got, setGot] = useState<GotBoard>(() => ({ view: undefined, at: Date.now() }));
  const load = useCallback(() => {
    api.stats
      .leaderboard()
      .then((v) => setGot({ view: v as LeaderboardView, at: Date.now() }))
      .catch(() => setGot((prev) => ({ view: prev.view ?? { network: false, people: [] }, at: prev.at })));
  }, [api]);
  const tick = useClock(true, REFRESH_MS);
  useEffect(load, [load, tick]);
  return got;
}

/** True a frame after it mounts: bars and marks start at zero and move to where they belong. */
export function useGrown(): boolean {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setGrown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return grown;
}
