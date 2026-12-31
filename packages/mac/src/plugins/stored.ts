/**
 * What a plugin keeps changed: its other pages hear it (`beluga.on('storage')`), in this window and in
 * your other ones, so none of them has to look again on a timer.
 */

export interface StoredChange {
  readonly plugin: string;
  readonly key: string;
  /** The page (or mod) that changed it: it knows already. */
  readonly from: string;
}

const NAME = 'beluga:plugin-stored';
// A channel doesn't hear itself: one says it, another listens.
let says: BroadcastChannel | undefined;

export const tellStored = (change: StoredChange): void => (says ??= new BroadcastChannel(NAME)).postMessage(change);

/** Calls `fn` with the key when another page of `plugin` changed it → stops. */
export function onStored(plugin: string, me: string, fn: (key: string) => void): () => void {
  const hears = new BroadcastChannel(NAME);
  hears.onmessage = (e: MessageEvent<StoredChange>): void => {
    if (e.data.plugin === plugin && e.data.from !== me) fn(e.data.key);
  };
  return () => hears.close();
}
