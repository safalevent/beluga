import { useEffect } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';

/**
 * How fast you type, for your stats (Usage): how many characters, and how long they took. Only those two
 * numbers are kept, never what you typed. A key costs a subtraction and two additions; every so often what
 * was added up goes to the daemon in one note.
 */

/** Longer than this between two keys and you were thinking, not typing. */
const PAUSE_MS = 2_000;
/** Less than this isn't worth a note yet. */
const ENOUGH_MS = 2_000;
const NOTE_EVERY_MS = 20_000;

export interface Typed {
  readonly chars: number;
  readonly ms: number;
}

export class TypingPace {
  private last = Number.NEGATIVE_INFINITY;
  private chars = 0;
  private ms = 0;

  /** A key at `now`: 1 character more, or one taken back (-1), which takes time too. */
  key(now: number, chars: 1 | -1): void {
    const gap = now - this.last;
    this.last = now;
    if (gap > PAUSE_MS || gap < 0) return;
    this.ms += gap;
    this.chars += chars;
  }

  /** Something that isn't typing went in (a paste, dictated words, a picked suggestion). */
  other(): void {
    this.last = Number.NEGATIVE_INFINITY;
  }

  /** What was typed since the last time, when it's enough to count. */
  take(): Typed | undefined {
    if (this.ms < ENOUGH_MS || this.chars < 1) return undefined;
    const typed = { chars: this.chars, ms: Math.round(this.ms) };
    this.chars = 0;
    this.ms = 0;
    return typed;
  }
}

/** Mounted once (App): every message box and other text area, never a terminal. */
export function useTypingPace(client: SocketClient): void {
  useEffect(() => {
    const pace = new TypingPace();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const note = (): void => {
      clearTimeout(timer);
      timer = undefined;
      const typed = pace.take();
      if (typed) void client.api.stats.note({ kind: 'typing', ...typed }).catch(() => undefined);
    };
    const input = (e: Event): void => {
      const { target } = e;
      if (!(e instanceof InputEvent) || !(target instanceof HTMLTextAreaElement) || target.classList.contains('xterm-helper-textarea')) return;
      if (e.inputType === 'insertText' ? e.data?.length === 1 : e.inputType === 'insertLineBreak') pace.key(e.timeStamp, 1);
      else if (e.inputType === 'deleteContentBackward') pace.key(e.timeStamp, -1);
      else return pace.other();
      timer ??= setTimeout(note, NOTE_EVERY_MS);
    };
    window.addEventListener('input', input, { capture: true, passive: true });
    window.addEventListener('blur', note);
    return () => {
      note();
      window.removeEventListener('input', input, { capture: true });
      window.removeEventListener('blur', note);
    };
  }, [client]);
}
