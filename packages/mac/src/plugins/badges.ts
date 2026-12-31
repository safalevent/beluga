import { useSyncExternalStore } from 'react';
import type { SidebarMode } from '../layout/sidebar-mode.js';

/** The counts your plugins put on their places (`beluga.badge`): this window's, gone with it. */
let badges: ReadonlyMap<SidebarMode, number> = new Map();
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l));

export function setBadge(mode: SidebarMode, count: number): void {
  if ((badges.get(mode) ?? 0) === count) return;
  badges = new Map(count ? [...badges, [mode, count]] : [...badges].filter(([m]) => m !== mode));
  for (const l of [...listeners]) l();
}

export const usePluginBadges = (): ReadonlyMap<SidebarMode, number> => useSyncExternalStore(subscribe, () => badges);
