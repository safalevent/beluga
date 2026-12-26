import path from 'node:path';
import type { NoticeEvent } from '../core/notify.js';
import type { Sentinels } from '../core/sentinel/sentinels.js';
import type { Store } from '../core/store.js';
import type { FactoryHere } from './service.js';
import { factoryExtensionOf } from './host.js';
import { FactorySentinels, attachFactorySentinels } from './sentinels-here.js';
import { SentinelMirror } from './sentinel-mirror.js';

/** The two ends of a factory's sentinels, as the daemon starts them (docs/factory.md, Sentinels). */

/** On a factory: its members' sentinels, for the API and what each member is shown. */
export function serveFactorySentinels(session: object, store: Store, sentinels: Sentinels, factory: Pick<FactoryHere, 'hears' | 'members' | 'access'>): FactorySentinels {
  const made = new FactorySentinels({
    sentinels,
    store,
    heard: (peer) => factory.hears(peer),
    nameOf: (peer) => factory.members.get(peer)?.name,
    access: (id) => factory.access.ownedSentinel(id)?.access ?? 'private',
    runsWith: (key) => factoryExtensionOf(session)?.pickedFor?.(key),
  });
  attachFactorySentinels(session, made);
  return made;
}

export interface MirrorHost {
  readonly store: Store;
  readonly sentinels: Sentinels;
  /** One call on a factory you're in (its id), as you. */
  readonly call: (factory: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  /** Beluga's folder here; null: in memory. */
  readonly home: string | null;
  readonly notify: (e: NoticeEvent) => void;
}

/** On your computer: your sentinels on the factories you're in, copied here and kept so. */
export function startSentinelMirror({ store, sentinels, call, home, notify }: MirrorHost): SentinelMirror {
  const mirror = new SentinelMirror({
    dir: home && path.join(home, 'factory-sentinels'),
    factories: () => store.getState().factories ?? [],
    call,
    projects: () => store.getState().projects,
    own: (id) => sentinels.list().some((s) => s.id === id),
    dispatch: (a) => store.dispatch(a),
    showAll: () => sentinels.showAll(),
    outputsChanged: (id) => sentinels.syncOutputs(id),
    notify,
    ran: (s, run, report) => sentinels.voice.ran(s, run, false, report),
  });
  sentinels.guests = mirror;
  mirror.also(sentinels.onChange((c) => mirror.ownChanged(c.ids)));
  let seen: unknown;
  const look = (): void => {
    const { factories } = store.getState();
    if (factories === seen) return;
    seen = factories;
    mirror.look();
  };
  mirror.also(store.subscribe(look));
  look();
  return mirror;
}
