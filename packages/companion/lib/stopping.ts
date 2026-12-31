import { useEffect, useState } from 'react';
import { store } from './store';

/** A stop that hasn't ended the run by now can be pressed again. */
const STOP_AGAIN_MS = 15_000;

interface Stopped {
  readonly stopped?: boolean;
  /** Your messages that were waiting there: taken out of the queue, for the box. */
  readonly returned?: readonly string[];
}

/**
 * Stop, as the conversation's button and its ••• use it: it says "stopping" from the tap until the
 * agent has ended (a run can take a few seconds to), and says why when it can't. `make` sends it.
 */
export function useStop(working: boolean, make: () => Promise<unknown>, onReturned: (words: string) => void): { readonly stopping: boolean; readonly stop: () => void } {
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!working) setStopping(false);
  }, [working]);
  useEffect(() => {
    if (!stopping) return;
    const t = setTimeout(() => setStopping(false), STOP_AGAIN_MS);
    return () => clearTimeout(t);
  }, [stopping]);
  const stop = (): void => {
    if (stopping) return;
    setStopping(true);
    make().then(
      (value) => {
        const r = value as Stopped | undefined;
        if (r?.returned?.length) onReturned(r.returned.join('\n'));
        if (r?.stopped !== false) return;
        setStopping(false);
        store.toast({ text: 'Your agent isn’t working here', tone: 'info' });
      },
      (e: Error) => {
        setStopping(false);
        store.toast({ text: `Couldn’t stop your agent: ${e.message}`, tone: 'error' });
      },
    );
  };
  return { stopping, stop };
}
