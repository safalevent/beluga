import { useCallback, useEffect, useRef, useState } from 'react';

const FOLLOW_MS = 1_000;

/** Something the daemon does in the background (an install, a sign-in), asked for once, then every second while `going`. `ended` runs as it stops. */
export function useFollowed<T extends { readonly id: string }>(ask: () => Promise<unknown>, isGoing: (run: T) => boolean, ended: () => unknown): { readonly runs: readonly T[]; readonly set: (run: T) => void; readonly look: () => void } {
  const [runs, setRuns] = useState<readonly T[]>([]);
  const latest = useRef({ ask, ended });
  latest.current = { ask, ended };
  // An older Beluga on that computer has none to tell of.
  const look = useCallback(() => void latest.current.ask().then((all) => setRuns(all as readonly T[]), () => undefined), []);
  const going = runs.some(isGoing);
  useEffect(look, [look]);
  useEffect(() => {
    if (!going) return undefined;
    const timer = setInterval(look, FOLLOW_MS);
    return () => {
      clearInterval(timer);
      void latest.current.ended();
    };
  }, [going, look]);
  return { runs, set: (run) => setRuns((all) => [...all.filter((r) => r.id !== run.id), run]), look };
}
