import type { Action, Store } from '../core/store.js';
import { type SentinelAction, type SentinelSlice, initialSentinel, reduceSentinel } from '../core/sentinel/model.js';

/**
 * The store the standby copies' Sentinels works on (cover-here.ts): it reads all of the factory's
 * state, but its own sentinels are its own, and what it says goes nowhere else. So the copies are in
 * no screen's state, on no list and in no count, by construction.
 */
export function sideStore(store: Store): Store {
  let own: SentinelSlice = initialSentinel;
  let from: { readonly real: ReturnType<Store['getState']>; readonly own: SentinelSlice; readonly both: ReturnType<Store['getState']> } | undefined;
  const side: Pick<Store, 'getState' | 'dispatch' | 'batch' | 'onAction' | 'subscribe'> = {
    getState: () => {
      const real = store.getState();
      if (!from || from.real !== real || from.own !== own) from = { real, own, both: { ...real, ...own } };
      return from.both;
    },
    dispatch: (a: Action) => {
      if (a.type.startsWith('sentinel_')) own = reduceSentinel(own, a as SentinelAction);
    },
    batch: (fn) => fn(),
    onAction: store.onAction,
    subscribe: store.subscribe,
  };
  return side as unknown as Store;
}
