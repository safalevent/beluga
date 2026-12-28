import { useSyncExternalStore } from 'react';
import { primaryKey } from './shortcuts-model.js';

/**
 * Undo without asking first: something you did that's easy to take back can be taken back
 * with ⌘Z for a few seconds. Most actions show nothing (no toasts in the app, BLG-1411); a
 * settle, a Remind Me Later and an archive also show the Undo bar (lib/UndoBar.tsx) for that time.
 */
export interface Undoable {
  readonly id: number;
  readonly text: string;
  readonly undo: () => void;
  /** The Undo bar shows it. */
  readonly bar: boolean;
}

export const UNDO_MS = 6000;
let current: Undoable | undefined;
let nextId = 1;
/** When you last typed or deleted something, in the same order: after `current`, ⌘Z in a box is about your words. */
let typedAt = 0;
const listeners = new Set<() => void>();

/**
 * `text` says what was done (on the bar, with `bar`). A new one replaces the last. `since`: when
 * you did it (undoMark, one for each), for an action that takes a while: what you did after it keeps the bar.
 */
export function showUndo(text: string, undo: () => void, opts: { readonly bar?: boolean; readonly since?: number | undefined } = {}): void {
  const id = opts.since ?? undoMark();
  if (current && current.id > id) return;
  set({ id, text, undo, bar: opts.bar === true });
  setTimeout(() => {
    if (current?.id === id) set(undefined);
  }, UNDO_MS);
}

/** The next place in the order of what can be undone. */
export const undoMark = (): number => nextId++;

/** Takes back the last undoable action, while it is still fresh. */
export function undoNow(): void {
  const was = current;
  if (!was) return;
  set(undefined);
  was.undo();
}

/** The undoable action now, for the bar. */
export function useUndoable(): Undoable | undefined {
  return useSyncExternalStore(subscribe, () => current);
}

/** ⌘Z takes it back, unless it is about text you are writing. */
export function undoKey(e: KeyboardEvent): void {
  if (!current || !primaryKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || writing(document.activeElement, current)) return;
  e.preventDefault();
  undoNow();
}

export function noteTyping(): void {
  typedAt = nextId++;
}

/** An empty box nobody typed in has nothing of its own to undo: settling a chat puts you in the next one's. */
function writing(el: Element | null, last: Undoable): boolean {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA' && last.bar && typedAt < last.id && !el.classList.contains('xterm-helper-textarea')) return (el as HTMLTextAreaElement).value !== '';
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable;
}

function set(next: Undoable | undefined): void {
  current = next;
  for (const l of [...listeners]) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
