import { useSyncExternalStore } from 'react';
import type { Tile } from '@beluga/core/sentinel/dashboard-model.js';
import type { Spot } from './use-tile-drag.js';

/**
 * The widget gallery and the board beside it, tied together: which board it is open for, and the
 * widget on its way from one to the other. The board shows that widget's place while it is in the
 * air, and lets the real tile glide in from where it was let go.
 */
export const INCOMING = '\u0000incoming';

export interface Incoming {
  readonly dashboardId: string;
  /** What is coming (its id is INCOMING until the board has it). */
  readonly tile: Tile;
  /** Over the board, the cell it would land on; none: not over it. */
  readonly spot?: Spot;
  /** Let go (or clicked): where it was on the screen, and the tiles there were before it. */
  readonly landing?: { readonly from: DOMRect; readonly before: ReadonlySet<string> };
}

let openFor: string | undefined;
let incoming: Incoming | undefined;
const listeners = new Set<() => void>();
const tell = (): void => listeners.forEach((l) => l());
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function openGallery(dashboardId: string): void {
  openFor = dashboardId;
  tell();
}
export function closeGallery(): void {
  openFor = undefined;
  incoming = undefined;
  tell();
}
export function setIncoming(next: Incoming | undefined): void {
  incoming = next;
  tell();
}
export const incomingNow = (): Incoming | undefined => incoming;
/** The dashboard the gallery is open for. */
export const useGallery = (): string | undefined => useSyncExternalStore(subscribe, () => openFor);
export const useIncoming = (dashboardId: string): Incoming | undefined => useSyncExternalStore(subscribe, () => (incoming?.dashboardId === dashboardId ? incoming : undefined));
