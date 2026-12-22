import type { MachineView } from '../machines/machines.js';
import type { FactoryView } from './factory.js';

/**
 * Places (BLG-1637): every computer work can run on, in one list that every feature reads. This
 * computer (`here`), each of your computers, and each factory you're in. Runs on, Move To, Continue
 * On, Run New Work On, the sidebar's remote work and presence all read it, so a member with no
 * computers of their own still sees their factory everywhere.
 *
 * A factory's place id is its computer's id (the start of the factory's key), the id its pane
 * dials. A computer of yours that is also a factory is listed once, as the factory.
 * Browser-safe: type imports only.
 */

export type PlaceKind = 'here' | 'computer' | 'factory';

export interface Place {
  /** `here`, a computer's id, or a factory's computer id (factoryPlaceId). */
  readonly id: string;
  readonly kind: PlaceKind;
  readonly name: string;
  readonly platform: MachineView['platform'];
  readonly online: boolean;
  /** A factory's own id (its full key). */
  readonly factoryId?: string;
}

/** What a place list knows of a factory. */
export type PlaceFactory = Pick<FactoryView, 'id' | 'name' | 'online'>;

/** The id a factory's place (its computer) goes by: the start of the factory's own key. */
export const factoryPlaceId = (f: Pick<FactoryView, 'id'>): string => f.id.slice(0, 16);

/** The factory a computer is, if it is one. */
const factoryAt = (id: string, factories: readonly PlaceFactory[]): PlaceFactory | undefined => factories.find((f) => f.id.startsWith(id));

/** This computer, your computers and the factories you're in: here first, then computers, then factories. */
export function buildPlaces(here: { readonly name: string; readonly platform: Place['platform'] }, machines: readonly Pick<MachineView, 'id' | 'name' | 'platform' | 'status'>[], factories: readonly PlaceFactory[]): Place[] {
  const computers = machines.filter((m) => !factoryAt(m.id, factories)).map((m): Place => ({ id: m.id, kind: 'computer', name: m.name, platform: m.platform, online: m.status === 'online' }));
  const onFactories = factories.map((f): Place => ({ id: factoryPlaceId(f), kind: 'factory', name: f.name, platform: machines.find((m) => f.id.startsWith(m.id))?.platform ?? 'linux', online: f.online, factoryId: f.id }));
  return [{ id: 'here', kind: 'here', name: here.name, platform: here.platform, online: true }, ...computers, ...onFactories];
}

/** The places that are elsewhere (all but here). */
export const elsewhere = (places: readonly Place[]): Place[] => places.filter((p) => p.kind !== 'here');

/**
 * The places elsewhere as computers, for what reads computers (Runs on's rows, placement, routing):
 * your computer as it is, a factory as its computer when you have it, else as the factory says.
 */
export function placeMachines(places: readonly Place[], machines: readonly MachineView[]): MachineView[] {
  return elsewhere(places).map((p) => {
    const m = machines.find((x) => x.id === p.id);
    if (m) return m;
    return { id: p.id, name: p.name, platform: p.platform, pairedAt: 0, status: p.online ? 'online' : 'offline', skew: 'same' };
  });
}
