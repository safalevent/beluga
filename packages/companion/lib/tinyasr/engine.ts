import { useSyncExternalStore } from 'react';
import type { TinyAsrSaid } from '../../../../src/shared/tinyasr-engine';
import { TINYASR_FILES } from '../../../../src/shared/voice-models';
import type { PageAnswer, PageAsk } from './messages';

/**
 * TinyASR on the phone: a page that nobody sees (components/SpeechEngine.tsx) writes down one phrase at a time.
 * The page is there only while it's needed: a while after the last phrase it goes, and its memory with it.
 */

/** Let go of this long after the last phrase (it holds about 250 MB). */
const IDLE_MS = 90_000;
/** Longer than this and it hangs (a phrase is 30 s at most, and takes a few). */
const LIMIT_MS = 90_000;

const FILES = Object.fromEntries(TINYASR_FILES.map((f) => [f.for, f.name]));

interface Waiting {
  readonly ask: PageAsk;
  resolve(a: PageAnswer): void;
  reject(e: Error): void;
  timer?: ReturnType<typeof setTimeout>;
}

/** 0: no page. Else the page to show: another number is a new one. */
let page = 0;
let pages = 0;
let send: ((m: string) => void) | undefined;
let last = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
const waiting = new Map<number, Waiting>();
const subs = new Set<() => void>();
const show = (n: number): void => {
  page = n;
  for (const f of [...subs]) f();
};

/** The page to have now (0: none), for the component. */
export const useSpeechPage = (): number =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => page,
  );

function ask(m: Omit<PageAsk, 'id' | 'files'>): Promise<PageAnswer> {
  if (idle) clearTimeout(idle);
  const id = ++last;
  return new Promise<PageAnswer>((resolve, reject) => {
    const w: Waiting = { ask: { id, files: FILES, ...m }, resolve, reject };
    waiting.set(id, w);
    // Also for a page that never comes.
    limit(w);
    if (!page) show(++pages);
    else if (send) post(w);
  }).finally(() => {
    if (waiting.size) return;
    if (idle) clearTimeout(idle);
    idle = setTimeout(closeSpeech, IDLE_MS);
  });
}

function limit(w: Waiting): void {
  clearTimeout(w.timer);
  w.timer = setTimeout(() => speechGone('The voice model took too long'), LIMIT_MS);
}

function post(w: Waiting): void {
  limit(w);
  send?.(JSON.stringify(w.ask));
}

/** From the page. `reply`: how to say something to it. */
export function heardFromPage(raw: string, reply: (m: string) => void): void {
  const a = JSON.parse(raw) as PageAnswer;
  if ('ready' in a) {
    send = reply;
    for (const w of waiting.values()) post(w);
    return;
  }
  const w = waiting.get(a.id);
  if (!w) return;
  waiting.delete(a.id);
  clearTimeout(w.timer);
  if (!('error' in a)) return w.resolve(a);
  w.reject(new Error(a.error));
  if (a.fatal) speechGone(a.error);
}

/** The page stopped (the phone wanted its memory back), or never came: what waited fails, and the next phrase gets a new one. */
export function speechGone(why = 'The voice model stopped'): void {
  const left = [...waiting.values()];
  waiting.clear();
  closeSpeech();
  for (const w of left) {
    clearTimeout(w.timer);
    w.reject(new Error(why));
  }
}

/** Let go of it, unless it's writing. */
export function closeSpeech(): void {
  if (waiting.size) return;
  send = undefined;
  if (page) show(0);
}

/** Loaded while you begin to speak. */
export const warmSpeech = (language: string): Promise<unknown> => ask({ language });

/** What was said in it (16 kHz mono 16-bit, base64). `hint`: with 'auto', the language expected. */
export async function writeSpeech(pcm: string, language: string, hint?: string): Promise<TinyAsrSaid> {
  const a = await ask({ pcm, language, ...(hint ? { hint } : {}) });
  if (!('said' in a)) throw new Error('The voice model gave no answer');
  return a.said;
}
