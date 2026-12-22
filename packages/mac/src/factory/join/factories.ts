import { useEffect, useSyncExternalStore } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { type FactoryView, inFactory, meOn } from '@beluga/shared/factory.js';
import { toast, useBeluga } from '../../lib/beluga.js';
import { type FactoryChange, OptimisticActions, SCREEN_ACTIONS, changeOf } from '../item/optimistic.js';

/**
 * The factories this Beluga is in (BLG-1527), as `factory.list` says. No poll (BLG-1640): the daemon
 * keeps one link per factory, the factory pushes its changes on it, and the daemon's `factories`
 * state changes at once. The app asks `factory.list` (on this computer, never over the network)
 * once when a screen first shows them, each time that state changes, and right after a join or a
 * leave. One listener per daemon client, whatever the number of screens. A Beluga in no factory
 * gets [] and shows nothing new anywhere.
 */

let factories: readonly FactoryView[] = [];
let asking: Promise<void> | undefined;
/** A change heard while an ask was out: one more ask after it, so the last change is never missed. */
let again = false;
const following = new WeakSet<object>();
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const l of [...listeners]) l();
};

/** The client a refusal is said on (the last that showed factories). */
let sayOn: SocketClient | undefined;

/** Every factory action, shown at once and taken back when refused (BLG-1676, item/optimistic.ts). */
export const factoryActions = new OptimisticActions({ onError: (text) => sayOn && toast(sayOn, text, 'error') });

/**
 * A factory's own screen (machines/pane-clients.ts): its Archive, Delete, Move, Stop and starts go
 * through the same helper, whichever menu or page made them. Nothing for a computer that isn't a factory.
 */
export function followFactoryScreen(machine: string, client: SocketClient): () => void {
  return client.onCall((method, args, done) => {
    if (!SCREEN_ACTIONS.has(method)) return;
    const factory = factories.find((f) => f.id.startsWith(machine));
    if (!factory) return;
    const view = client.store.getState().view;
    const change: FactoryChange = method === 'session.stopAgent' ? (view.kind === 'workspace' ? { kind: 'stop', id: view.id } : { kind: 'none' }) : changeOf(method, args, meOn(factory));
    // The screen says its own failures (forwarded toasts): the helper only takes the change back.
    void factoryActions.run(factory.id, change, () => done, { quiet: true });
  });
}

/** The factories with every pending action on them, kept the same object until either changes. */
let shown: readonly FactoryView[] = factories;
const reshow = (): void => {
  shown = factoryActions.overlay(factories);
  emit();
};
factoryActions.subscribe(reshow);

/** Run one factory action through the helper: its change shows now, its answer comes back (undefined: refused). */
export function runFactoryAction(client: SocketClient, factory: string, change: FactoryChange, act: () => Promise<unknown>): Promise<unknown> {
  sayOn = client;
  return factoryActions.run(factory, change, act);
}

/** Ask the daemon again (one ask at a time); an older daemon or an error leaves what was known. */
export function refreshFactories(client: SocketClient): Promise<void> {
  if (asking) {
    again = true;
    return asking;
  }
  asking = client
    .call('factory.list')
    .then(
      (list) => {
        const next = Array.isArray(list) ? (list as FactoryView[]) : [];
        if (JSON.stringify(next) === JSON.stringify(factories)) return;
        factories = next;
        // The factory's own view: answered actions it shows are done (before drawing, so nothing flickers).
        factoryActions.heard(next);
        reshow();
      },
      () => undefined,
    )
    .finally(() => {
      asking = undefined;
      if (!again) return;
      again = false;
      void refreshFactories(client);
    });
  return asking;
}

/** The daemon's pushed `factories` state changing: ask once more. Started once per client. */
function follow(client: SocketClient): void {
  sayOn ??= client;
  if (following.has(client)) return;
  following.add(client);
  let last = client.store.getState().factories;
  client.store.subscribe(() => {
    const now = client.store.getState().factories;
    if (now === last) return;
    last = now;
    void refreshFactories(client);
  });
  void refreshFactories(client);
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The factories you're in, kept fresh while this screen shows. */
export function useFactories(): readonly FactoryView[] {
  const { home: client } = useBeluga();
  useEffect(() => follow(client), [client]);
  return useSyncExternalStore(subscribe, () => shown);
}

/** Whether an action on this factory (or one of its items, by id or task key) is waiting on the factory. */
export function usePendingFactory(factory: string, id?: string): boolean {
  return useSyncExternalStore(subscribe, () => factoryActions.pending(factory, id));
}

/** The factories as last heard, outside React (a start sends what its work runs with: BLG-1572). */
export const currentFactories = (): readonly FactoryView[] => shown;

/** Whether you're in any factory: the one check every factory screen asks (shared/factory.ts inFactory). */
export const useInFactory = (): boolean => inFactory({ factories: useFactories() });
