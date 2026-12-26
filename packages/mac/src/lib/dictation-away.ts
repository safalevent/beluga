import { useEffect, useSyncExternalStore } from 'react';
import { inApp } from './boot.js';
import { type EndedSaid, endedWords, isAway } from './dictation-away-model.js';
import { type DictationState, dictationWave, getDictation, homeShows, onSound, subscribeDictation, type WaveFrame } from './dictation.js';

/**
 * You left the chat you're dictating in (BLG-1833): for another page, or another app. This window
 * goes on recording and writing it down, and the pill over the screen (src/voicepill) shows it: it
 * gets the words and the sound's levels from here, and never opens a microphone of its own. Back in
 * the chat, the pill goes and the message box shows it all again.
 *
 * In a browser there's no pill over other apps: the same pill shows in the page, on its other pages.
 */

/** What the pill is told, several times a second while you're away. */
export interface Followed {
  /** None: it's over, or you're back in the chat. */
  readonly state?: DictationState;
  /** The levels since it was last told, each `ago` ms (the two windows' clocks differ). */
  readonly wave: ReadonlyArray<{ readonly level: number; readonly speaking: boolean; readonly ago: number }>;
  /** What became of it, when it ended while you were away. */
  readonly said?: EndedSaid;
}
export const FOLLOW = 'voice-pill-follow';
const TELL_MS = 50;

/* ---------- In a browser: the page's own pill ---------- */

let inPage: Followed | undefined;
const subs = new Set<() => void>();
function showInPage(next: Followed | undefined): void {
  inPage = next;
  for (const f of [...subs]) f();
}
export const useFollowedInPage = (): Followed | undefined =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => inPage,
  );

/** `shortcut`: the talk shortcut when it only works in Beluga, so it stops this one from any app too. */
export function useDictationAway(shortcut: string | undefined): void {
  useEffect(() => {
    let away = false;
    let toldAt = 0;
    let newest: WaveFrame | undefined;
    // In the order they're made: the pill's window first, what it shows after.
    let turn: Promise<unknown> = Promise.resolve();
    const native = (run: () => Promise<unknown>): void => void (turn = turn.then(run).catch(() => undefined));
    const follow = (on: boolean): void => native(async () => (await import('@tauri-apps/api/core')).invoke('voice_pill_follow', { on, shortcut: shortcut ?? null }));

    const tell = (more: Omit<Followed, 'wave'>): void => {
      toldAt = performance.now();
      const all = dictationWave();
      const wave = all.slice(newest ? all.indexOf(newest) + 1 : 0).map((w) => ({ level: w.level, speaking: w.speaking, ago: toldAt - w.at }));
      newest = all.at(-1);
      const next: Followed = { ...more, wave };
      if (inApp()) native(async () => (await import('@tauri-apps/api/event')).emitTo('voice-pill', FOLLOW, next));
      else showInPage(next);
    };
    // A browser's page can't show anything over other apps.
    const focused = (): boolean => !inApp() || document.hasFocus();
    const look = (): void => {
      const d = getDictation();
      const now = isAway(d.kind, homeShows(), focused());
      if (now) {
        if (!away && inApp()) follow(true);
        away = true;
        return tell({ state: d });
      }
      if (!away) return;
      away = false;
      const seen = homeShows() && focused();
      const said = seen ? undefined : endedWords(d);
      tell(said ? { said } : {});
      if (inApp()) follow(false);
    };
    const heard = (): void => {
      if (performance.now() - toldAt >= TELL_MS) {
        toldAt = performance.now();
        look();
      }
    };
    const offs = [subscribeDictation(look), onSound(heard)];
    window.addEventListener('focus', look);
    window.addEventListener('blur', look);
    return () => {
      for (const off of offs) off();
      window.removeEventListener('focus', look);
      window.removeEventListener('blur', look);
      if (!away) return;
      tell({});
      if (inApp()) follow(false);
    };
  }, [shortcut]);
}
