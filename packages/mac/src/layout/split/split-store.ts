import { useSyncExternalStore } from 'react';
import { NO_SPLIT, type SplitState, groupToSave, isSplit, savedSplit } from './split-model.js';

/**
 * The window's chats side by side (split-model.ts), kept for the window and saved between
 * launches (the chats and their widths; Full Screen starts off).
 */

const KEY = 'beluga.split.v1';

let state: SplitState = load();
const listeners = new Set<() => void>();
let nextId = 0;

function load(): SplitState {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? savedSplit(JSON.parse(raw)) : NO_SPLIT;
  } catch {
    return NO_SPLIT;
  }
}

function save(next: SplitState): void {
  try {
    if (!isSplit(next) && !next.others.length) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ ...(isSplit(next) ? (groupToSave(next) as object) : {}), others: next.others.map(groupToSave) }));
  } catch {
    // Private mode, or full: the split just isn't kept.
  }
}

export const getSplit = (): SplitState => state;

export function setSplit(next: SplitState): void {
  if (next === state) return;
  const was = state;
  // One chat left is no split on screen (the waiting ones stay).
  state = next.panes.length < 2 && (next.panes.length || next.sizes.length || next.full) ? { ...next, panes: [], focus: 0, sizes: [], full: false } : next;
  if (state === was) return;
  save(state);
  for (const l of [...listeners]) l();
}

export const subscribeSplit = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** A new pane's id (its React key). */
export const newPaneId = (): string => `pane-${++nextId}`;

export function useSplit<T>(pick: (s: SplitState) => T): T {
  return useSyncExternalStore(subscribeSplit, () => pick(state));
}

/*
 * How panes come and go (SplitView.tsx): a pane opened just now grows in from nothing; a pane
 * closing shrinks away before it's gone. Window-only, never saved.
 */
const entering = new Set<string>();
const leaving = new Set<string>();
const motionListeners = new Set<() => void>();
let motionVersion = 0;

/** The pane `id` was opened just now: it grows in. */
export const markEntering = (id: string): void => void entering.add(id);

/** Whether the pane `id` grows in (read as it's first drawn; `doneEntering` once it has). */
export const isEntering = (id: string): boolean => entering.has(id);

export const doneEntering = (id: string): void => void entering.delete(id);

export function markLeaving(id: string, on: boolean): void {
  if (on === leaving.has(id)) return;
  if (on) leaving.add(id);
  else leaving.delete(id);
  motionVersion++;
  for (const l of [...motionListeners]) l();
}

const subscribeMotion = (l: () => void): (() => void) => {
  motionListeners.add(l);
  return () => void motionListeners.delete(l);
};

/** Whether the pane `id` is on its way out. */
export function useLeaving(id: string): boolean {
  useSyncExternalStore(subscribeMotion, () => motionVersion);
  return leaving.has(id);
}
