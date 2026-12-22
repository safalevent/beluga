import type { ClipboardEvent } from 'react';
import { useSyncExternalStore } from 'react';
import { kindOfCode } from '@beluga/shared/codes.js';

/**
 * The Join a Factory sheet (BLG-1527), opened from anywhere: a beluga://factory#… link, a friend's
 * invite card in a DM, or Settings › Your Computers. `accept`: the link that came in, ready to join.
 */
export interface FactoryJoinAsk {
  readonly accept?: string;
}

let current: FactoryJoinAsk | undefined;
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const l of [...listeners]) l();
};

export function openFactoryJoin(ask: FactoryJoinAsk = {}): void {
  current = ask;
  emit();
}

export function closeFactoryJoin(): void {
  if (!current) return;
  current = undefined;
  emit();
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useFactoryJoin = (): FactoryJoinAsk | undefined => useSyncExternalStore(subscribe, () => current);

/**
 * A factory's invite pasted into any box (BLG-1652): Join a Factory opens with it filled in, instead
 * of the invite landing in a message. Only a paste that is the whole invite, and surely a factory's.
 * True when it opened.
 */
export function joinOnPaste(e: ClipboardEvent): boolean {
  const text = e.clipboardData?.getData('text/plain')?.trim() ?? '';
  if (!text || text.length > 2000 || kindOfCode(text).kind !== 'factory') return false;
  e.preventDefault();
  openFactoryJoin({ accept: text });
  return true;
}
