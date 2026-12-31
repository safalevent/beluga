import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { TranscriptView, VoiceMacView } from '@beluga/companion/protocol.js';
import { claudeVoiceLanguage, likelyLanguages, triesClaude } from '@beluga/shared/claude-voice.js';
import { TINYASR_BYTES, TINYASR_KNOWS, VOICE_MODELS, voiceKnows, voiceSize } from '@beluga/shared/voice-models.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { claudeCant, type ClaudeVoiceStatus } from './claude-voice-words.js';
import { copyText } from './copy.js';
import type { DictationAnswer } from './dictation-question.js';
import { insertText } from '../chat/paste-paths.js';
import { inApp } from './boot.js';
import { followVoiceAnswers, getPrefs, setPrefs, usePrefs, type UiPrefs } from './prefs.js';
import { FORGOTTEN_MS, joinPhrases, PhraseCutter, Recorded, Resampler } from '@beluga/shared/voice-phrases.js';
import { useDictationAway } from './dictation-away.js';
import { pillLift, pillScale } from '../voicepill/pill-look.js';
import { actionReady } from '../voicepill/voice-actions.js';
import { PhraseDraft } from './dictation-draft.js';
import { accelLabel, cleanWords, dictationAudio, HOLD_MS, matchesAccel, parseAccel, spoken, wavFromFloats } from './dictation-model.js';
import { isRecording, useRecording } from './shortcuts.js';
import { microphoneSettings, thisComputer } from './os-words.js';

/**
 * Speak instead of typing (BLG-145): the microphone beside Send, and the talk shortcut (Settings ›
 * Voice). The window records (getUserMedia, from the microphone picked there), and each pause cuts a phrase (BLG-160) that the daemon
 * writes down on this computer at once (voice.transcribe: TinyASR, in English, Turkish and Italian), in order, while you keep talking; so when you stop, the words are ready. They go
 * in at the cursor of the box you were in, to read over; or, with Send right away, they're sent.
 * The phrase you're still saying shows too, written down again as it grows (dictation-draft.ts).
 *
 * Signed in to Claude, Claude Code's own dictation writes it down instead (src/agent/claude-voice.ts).
 * It opens the microphone itself, so one Claude is kept open and ready for you: it
 * listens a tenth of a second after the click, and "listening" shows only once it does. The window
 * records too: when Claude can't, or hears nothing, the computer's own model writes down all of it.
 *
 * The shortcut: hold it and talk, let go to write it in; or tap it, talk, then ↩ (or the shortcut
 * again). ⌘↩ writes it in and sends it whatever the setting. Esc stops it, and never loses what you said:
 * its words are asked about (dictation-question.ts), and a recording that couldn't be written down is
 * kept for another try until you let it go. "From any app"
 * registers it with macOS, so it brings Beluga forward and listens from wherever you are.
 *
 * It belongs to the chat it began in, not to the text field on screen: go to another page or another
 * app and it listens on, shown by the pill over the screen (dictation-away.ts); come back and the
 * message box shows it again. Finished while you're away, the words wait in that chat's box.
 * With no message box on screen (Work, Pod, Files), or in another text field, the pill shows it from
 * the start, and the words go where you're typing (else on the clipboard).
 */

/** A phrase cut at a pause: being written down, written, or not (it failed). */
export interface Phrase {
  readonly id: number;
  readonly status: 'writing' | 'done' | 'failed';
  readonly text?: string;
  /** The words so far, still changing (Claude's, or a draft). */
  readonly live?: boolean;
}

/** Who writes down what you say: Claude, or a model on this computer. */
export type VoiceWriter = 'claude' | LocalModel;
export type LocalModel = 'tinyasr';
/** The computer's own model. */
export const LOCAL_MODEL: LocalModel = 'tinyasr';

/** The words just went into the box: all of `value` is in it, while the last letters still come in over it (chat/Dictation.tsx). */
export interface Landed {
  readonly value: string;
  readonly caret: number;
  readonly before: string;
  readonly words: string;
  readonly after: string;
}

export type DictationState =
  /** `asking`: who should write it down, before the first time (Claude, or this computer). */
  | { readonly kind: 'off'; readonly error?: string; readonly asking?: boolean; readonly landed?: Landed; /** Claude didn't write it down: why, and who did. */ readonly note?: string; /** Where the words just went: the message box, or sent. */ readonly ended?: 'box' | 'sent' | 'field' | 'copied' }
  | { readonly kind: 'getting'; readonly model: LocalModel; readonly progress: number }
  | { readonly kind: 'listening'; readonly since: number; readonly phrases: readonly Phrase[] }
  /** Stopped: the last phrases are being written down (then they go in, or are sent). */
  | { readonly kind: 'writing'; readonly phrases: readonly Phrase[]; readonly send: boolean; /** Esc: the words will be asked about, not written in. */ readonly asks?: boolean; /** The model that writes them down is still coming. */ readonly getting?: Coming }
  /** Stopped with esc: the words, until you say whether to copy them or let them go. */
  | { readonly kind: 'kept'; readonly words: string; /** Claude didn't write it down: who did. */ readonly note?: string }
  /** It couldn't be written down (all of it, or the parts missing from `words`): the recording waits for another try, or until you let it go. */
  | { readonly kind: 'failed'; readonly words: string; readonly why?: string }
  /** Claude writes down one language at a time, and this computer has several: which do you speak? */
  | { readonly kind: 'language'; readonly languages: readonly string[] };

/** A model on its way here, 0 to 1. */
interface Coming {
  readonly model: LocalModel;
  readonly progress: number;
}

let state: DictationState = { kind: 'off' };
const subs = new Set<() => void>();
const set = (next: DictationState): void => {
  state = next;
  for (const f of [...subs]) f();
};
export const getDictation = (): DictationState => state;
/** Hear about every change (returns the way to stop). */
export function subscribeDictation(f: () => void): () => void {
  subs.add(f);
  return () => void subs.delete(f);
}
export function useDictation(): DictationState {
  return useSyncExternalStore(subscribeDictation, getDictation);
}

/* ---------- Where the words go: the boxes that take them ---------- */

interface Target {
  readonly el: () => HTMLTextAreaElement | null;
  /** Takes the words itself, not into a box (the pill over other apps). */
  readonly take?: (words: string) => void;
  /** No message box: the words go into this text field, or where you're typing by then. */
  readonly anywhere?: { readonly field: HTMLElement | undefined; /** Into a page in a frame (a plugin's): false when it is gone. */ readonly put?: (words: string) => boolean; /** Its field is on the screen, with the strings on it (plugins/PageVoice.tsx). */ readonly shows?: () => boolean };
  readonly send: () => void;
  /** The conversation (or project page) it writes into, for your stats. */
  readonly channel: () => string | undefined;
  /** Whose words the box holds now: one text field shows one chat after another. */
  readonly key: () => string | undefined;
}
const targets = new Set<Target>();
let lastTarget: Target | undefined;
/** The box the words go to while one is being written down. */
let into: Target | undefined;
/** Where it began: the chat, what its box held and where the cursor was. */
interface Place {
  readonly key: string | undefined;
  readonly channel: string | undefined;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}
let place: Place | undefined;
function goInto(t: Target): void {
  into = t;
  const el = t.el();
  place = { key: t.key(), channel: t.channel(), value: el?.value ?? '', start: el?.selectionStart ?? el?.value.length ?? 0, end: el?.selectionEnd ?? el?.value.length ?? 0 };
}
/** The box of the chat it began in, while that chat is on screen. */
function home(): Target | undefined {
  if (!into || into.take || into.anywhere) return into;
  if (place?.key === undefined) return into.el()?.isConnected ? into : undefined;
  return [...targets].find((t) => t.key() === place!.key && t.el()?.isConnected);
}
const isHome = (el: HTMLTextAreaElement | null): boolean => Boolean(el) && home()?.el() === el;
/** The box it writes into can be seen in this window now. */
export const homeShows = (): boolean => showsInPage() || (home()?.el()?.getClientRects().length ?? 0) > 0;
/** It goes into a page that shows it at its own field. What it asks (esc, a language) is still the pill's. */
const showsInPage = (): boolean => goesOn() && Boolean(into?.anywhere?.shows?.());
/** It has no message box: the pill shows all of it. */
export const dictatingBoxless = (): boolean => Boolean(into?.anywhere) && !showsInPage();
/** What's before and after the words in this box. */
export function aroundWords(el: HTMLTextAreaElement): { readonly before: string; readonly after: string } {
  const at = placeIn(el);
  return { before: el.value.slice(0, at.start), after: el.value.slice(at.end) };
}
/** Where the words go in it: where the cursor was, unless what it holds has changed since. */
const placeIn = (el: HTMLTextAreaElement): { readonly start: number; readonly end: number } =>
  place && place.value === el.value ? { start: place.start, end: place.end } : { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length };
/** The box holds what it held when it began (going back to a chat, its own words come a moment after). */
export const holdsItsWords = (el: HTMLTextAreaElement): boolean => place?.value === el.value;

/** Words finished while their chat wasn't on screen: its box takes them when it is. */
const waiting = new Map<string, string>();

const goesOn = (): boolean => state.kind === 'getting' || state.kind === 'listening' || state.kind === 'writing';
export const dictatingInto = (el: HTMLTextAreaElement | null): boolean => goesOn() && isHome(el);
/** What went wrong shows under the box it was meant for (or the first on screen, when there was none). */
export const errorIn = (el: HTMLTextAreaElement | null): string | undefined =>
  state.kind === 'off' && state.error && el && (home() ? isHome(el) : pickTarget()?.el() === el) ? state.error : undefined;

/** The words that just went into this box, until their last letter is there. */
export const landedIn = (el: HTMLTextAreaElement | null): Landed | undefined => (state.kind === 'off' && state.landed && isHome(el) ? state.landed : undefined);
/** Their last letter is there, or you went on: the box shows its own text again. */
export function doneLanding(landed: Landed): void {
  if (state.kind !== 'off' || state.landed !== landed) return;
  const { landed: _, ...rest } = state;
  set(rest);
}
/** Which recording this is. */
export const dictationRun = (): number => run;

/** What it asks is asked at this box (dictation-question.ts). */
export const asksIn = (el: HTMLTextAreaElement | null): boolean => state.kind !== 'off' && isHome(el);

/** Who should write it down is asked in this box. */
export const askingIn = (el: HTMLTextAreaElement | null): boolean => state.kind === 'off' && Boolean(state.asking) && isHome(el);

/** A composer takes dictated words (and Send right away sends them with its own send). `key`: whose words its box holds. */
export function useDictationTarget(ref: React.RefObject<HTMLTextAreaElement | null>, send: () => void, key: string, channel?: string): void {
  const sendRef = useRef(send);
  sendRef.current = send;
  const channelRef = useRef(channel);
  channelRef.current = channel;
  const keyRef = useRef(key);
  keyRef.current = key;
  useLayoutEffect(() => {
    const t: Target = { el: () => ref.current, send: () => sendRef.current(), channel: () => channelRef.current, key: () => keyRef.current };
    targets.add(t);
    const focused = (): void => void (lastTarget = t);
    const el = ref.current;
    el?.addEventListener('focus', focused);
    if (el && document.activeElement === el) lastTarget = t;
    return () => {
      el?.removeEventListener('focus', focused);
      targets.delete(t);
      if (lastTarget === t) lastTarget = undefined;
      moved();
    };
  }, [ref]);
  // Another chat in the same box, or the one it began in again.
  useLayoutEffect(moved, [key]);
  useEffect(() => {
    if (!waiting.has(key)) return;
    // Once the box holds its own words again.
    const raf = requestAnimationFrame(() => {
      const el = ref.current;
      const words = waiting.get(key);
      if (!el || !words || keyRef.current !== key) return;
      waiting.delete(key);
      const end = el.value.length;
      insertText(el, spoken(el.value, words), { start: end, end });
    });
    return () => cancelAnimationFrame(raf);
  }, [key, ref]);
}

/** Another box is on screen, so another one may be the one it writes into: every box looks again. */
function moved(): void {
  if (state.kind !== 'off' || state.landed) set({ ...state });
}

/** The field of a page it writes into went, or is back: what shows it looks again. */
export const dictationMoved = (): void => moved();

let only: Target | undefined;
/** This window has no boxes: every word goes to `take` (the pill over other apps, src/voicepill). */
export function dictateTo(take: (words: string) => void): void {
  only = { el: () => null, send: () => undefined, channel: () => undefined, key: () => undefined, take };
}
/** The way to Beluga, when it isn't there yet (the pill records first and connects meanwhile). */
export function dictateThrough(c: SocketClient): void {
  client = c;
}

const shows = (el: Element | null | undefined): boolean => Boolean(el?.isConnected && el.getClientRects().length);
const isTerminal = (el: Element): boolean => el.classList.contains('xterm-helper-textarea');
/** The text field or terminal you're typing in. */
function typingIn(): HTMLElement | undefined {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !shows(el)) return undefined;
  if (el instanceof HTMLTextAreaElement) return el.disabled || (el.readOnly && !isTerminal(el)) ? undefined : el;
  if (el instanceof HTMLInputElement) return /^(text|search|url|tel)$/.test(el.type) && !el.disabled && !el.readOnly ? el : undefined;
  return el.isContentEditable ? el : undefined;
}
const boxless = (field?: HTMLElement): Target => ({ el: () => null, send: () => undefined, channel: () => undefined, key: () => undefined, anywhere: { field } });

/** The box or text field you're in, else the box you were last in, else the first on screen (the chat's), else none of them. */
function pickTarget(prefer?: HTMLTextAreaElement | null): Target {
  if (only) return only;
  const live = [...targets].filter((t) => t.el()?.isConnected && !t.el()?.disabled);
  const its = live.find((t) => t.el() === prefer) ?? live.find((t) => t.el() === document.activeElement);
  if (its) return its;
  const field = typingIn();
  // A terminal beside a chat: you speak to the chat.
  if (field && !isTerminal(field)) return boxless(field);
  const seen = live.filter((t) => shows(t.el()));
  return (lastTarget && seen.includes(lastTarget) ? lastTarget : seen[0]) ?? boxless(field);
}

/** Words of a dictation without a message box: into its text field, else where you're typing now, else a message box on screen by now. False: nowhere. */
function putAnywhere(words: string, began: HTMLElement | undefined): boolean {
  const el = (shows(began) ? began : undefined) ?? typingIn() ?? pickTarget().el();
  if (!el) return false;
  if (isTerminal(el)) {
    el.focus();
    const data = new DataTransfer();
    data.setData('text/plain', words);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    return true;
  }
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    insertText(el, spoken(el.value.slice(0, el.selectionStart ?? el.value.length), words));
    return true;
  }
  el.focus();
  return document.execCommand('insertText', false, words);
}

/* ---------- The model ---------- */

/** The language of this recording, when it isn't the one in Settings (a talk shortcut of your own). */
let itsLanguage: string | undefined;
const voicePrefs = (): UiPrefs => (itsLanguage === undefined ? getPrefs() : { ...getPrefs(), voiceLanguage: itsLanguage });

let client: SocketClient | undefined;
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The model's here, or comes now (the bar shows how far): → it's ready. False: you stopped waiting. */
async function modelReady(model: LocalModel, waits: () => boolean, show: (its: Coming) => void): Promise<boolean> {
  const api = client!.api;
  let v = (await api.voice.models()) as VoiceMacView;
  const here = (x: VoiceMacView) => x.models.find((m) => m.model === model);
  if (here(v)?.ready) return waits();
  if (!waits()) return false;
  show({ model, progress: 0 });
  v = (await api.voice.prepare()) as VoiceMacView;
  for (;;) {
    const m = here(v);
    if (m?.ready) return waits();
    if (m?.error && m.progress === undefined) throw new Error(m.error);
    if (!waits()) return false;
    show({ model, progress: m?.progress ?? 0 });
    await new Promise((r) => setTimeout(r, 800));
    if (!waits()) return false;
    v = (await api.voice.models()) as VoiceMacView;
  }
}

/** The same, for what you said already: it goes on being written down on screen. */
async function modelToWrite(mine: number): Promise<boolean> {
  const show = (getting?: Coming): void => {
    if (state.kind !== 'writing') return;
    const { getting: _, ...rest } = state;
    set(getting ? { ...rest, getting } : rest);
  };
  const ready = await modelReady(LOCAL_MODEL, () => mine === run && state.kind === 'writing', show);
  if (ready) show();
  return ready;
}

/* ---------- The waveform (read by the pill's canvas at its own pace, not through React) ---------- */

/** Each 30 ms of the recording: how loud, and whether it was speech. */
export interface WaveFrame {
  readonly level: number;
  readonly speaking: boolean;
  /** When (performance.now). */
  readonly at: number;
}
const WAVE_KEEP = 60;
let wave: WaveFrame[] = [];
/** The frames so far (the newest last): the pill draws the last moment of it. */
export const dictationWave = (): readonly WaveFrame[] => wave;
/** Hear each bit of sound as it comes in (some 40 times a second; also in a window behind others, whose timers are slow). */
const soundSubs = new Set<() => void>();
export function onSound(f: () => void): () => void {
  soundSubs.add(f);
  return () => void soundSubs.delete(f);
}

/* ---------- Recording, cut into phrases ---------- */

/** A part of the recording, in samples. */
interface Span {
  readonly from: number;
  readonly to: number;
}
interface Recording {
  readonly stream: MediaStream;
  readonly ctx: AudioContext;
  readonly node: ScriptProcessorNode;
}
let rec: Recording | undefined;
/** The recording at 16 kHz, without what's written down already. */
let recorded = new Recorded();
let cutter: PhraseCutter | undefined;
/** Phrases are written down one after another; `run` counts recordings, so a cancelled one's answers are dropped. */
let queue: Promise<void> = Promise.resolve();
let run = 0;
let phrases: Phrase[] = [];
/** Where each phrase is in the recording, for another try. */
let spans: ReadonlyMap<number, Span> = new Map();
/** Why the last one failed. */
let whyFailed: string | undefined;
/** The way to Beluga this recording began with. */
let reaching: Promise<SocketClient> | undefined;
/** Claude didn't write this one down: why, and who does. */
let note: string | undefined;
/** The shortcut went down at (push-to-talk if it's held past HOLD_MS). */
let keyDownAt: number | undefined;

/** Esc stopped it: its words are asked about, not written in. */
let asks = false;
/** When it last put a question in front of you. */
let askedAt = 0;
/** Who writes this one down: not known yet (Claude is opening), Claude, or the computer's own model. */
let writer: 'opening' | 'claude' | 'local' = 'local';
/** The phrases cut while it isn't the computer's own model: for when it has to after all. */
let held: Span[] = [];
/** Claude listening now: its id, and asking for its words. */
let claude: { readonly id: string; readonly ask: () => void } | undefined;

const WORDS_EVERY_MS = 250;
const KEEP_READY_MS = 4 * 60_000;

/** The phrase you're still saying, when the computer's own model writes. */
let draft: PhraseDraft | undefined;
/** The language the model heard in this recording, with 'auto'. */
let told: string | undefined;

const phrasesNow = (): readonly Phrase[] => (draft?.text ? [...phrases, { id: phrases.length, status: 'writing', text: draft.text, live: true }] : phrases);
function showPhrases(): void {
  if (state.kind === 'listening') set({ ...state, phrases: phrasesNow() });
  else if (state.kind === 'writing') set({ ...state, phrases: phrasesNow() });
}

function stopRecording(): void {
  const r = rec;
  rec = undefined;
  if (!r) return;
  r.node.onaudioprocess = null;
  r.node.disconnect();
  for (const t of r.stream.getTracks()) t.stop();
  void r.ctx.close().catch(() => undefined);
}

/** A part of the recording, by the computer's own model. */
async function transcribePart(from: number, to: number): Promise<TranscriptView> {
  const language = voicePrefs().voiceLanguage;
  const mine = run;
  const wav = wavFromFloats(recorded.slice(from, to));
  let bin = '';
  for (let i = 0; i < wav.length; i += 0x8000) bin += String.fromCharCode(...wav.subarray(i, i + 0x8000));
  // A word alone can be too short to tell its language: then it's the one of the words before it, or this computer's.
  const hint = language === 'auto' ? (told ?? navigator.language.toLowerCase().split('-')[0]) : undefined;
  const r = (await client!.api.voice.transcribe(btoa(bin), { language, ...(hint && /^[a-z]{2,3}$/.test(hint) ? { hint } : {}) })) as TranscriptView;
  if (mine === run && language === 'auto' && r.language) told = r.language;
  return { ...r, text: cleanWords(r.text) };
}

/** Drafts of the phrases of this recording. */
function newDraft(): PhraseDraft {
  const mine = run;
  return new PhraseDraft(
    (from, to) => transcribePart(from, to).then((r) => r.text),
    () => {
      if (mine === run) showPhrases();
    },
  );
}

/** A phrase cut out: written down after the ones before it. */
function writeDown(from: number, to: number): void {
  const id = phrases.length;
  // Its draft stays in its place until then.
  const sofar = draft?.end();
  phrases = [...phrases, { id, status: 'writing', ...(sofar ? { text: sofar, live: true } : {}) }];
  spans = new Map(spans).set(id, { from, to });
  writePhrase(id);
}

/** That phrase, in its turn. One that fails keeps its part of the recording. */
function writePhrase(id: number): void {
  const mine = run;
  const { from, to } = spans.get(id)!;
  showPhrases();
  queue = queue.then(async () => {
    if (mine !== run || !client) return;
    const { text, missed } = await transcribePart(from, to).catch((e: unknown) => ({ text: undefined, missed: { why: errorText(e), language: undefined } }));
    if (mine !== run) return;
    if (missed) whyFailed = missed.why;
    // Failed, its draft is better than nothing. In a language the model doesn't know, the draft is made up.
    phrases = phrases.map((x) => (x.id !== id ? x : missed ? { id, status: 'failed', ...(x.text && !missed.language ? { text: x.text } : {}), ...(x.live ? { live: true } : {}) } : { id, status: 'done', ...(text ? { text } : {}) }));
    recorded.forget(Math.min(to, ...phrases.filter((x) => x.status !== 'done').map((x) => spans.get(x.id)!.from)));
    showPhrases();
  });
}

/** A phrase cut at a pause: written down now, or kept while Claude writes. */
function phraseCut(cut: { readonly start: number; readonly end: number; readonly speechMs: number }): void {
  // A phrase of noise (a click, a cough) isn't worth writing down.
  if (cut.speechMs < 200) return void draft?.end();
  if (writer === 'local') writeDown(cut.start, cut.end);
  else held.push({ from: cut.start, to: cut.end });
}

/** The computer's own model from here on, with everything said so far. */
function localWrites(): void {
  writer = 'local';
  claude = undefined;
  phrases = [];
  spans = new Map();
  draft = newDraft();
  const kept = held;
  held = [];
  for (const h of kept) writeDown(h.from, h.to);
}

/* ---------- Claude's own dictation ---------- */

type ClaudeLanguage = Parameters<SocketClient['api']['voice']['claudeStart']>[0];
/** What this computer says of its languages: asked once. */
let systemLanguages: Promise<readonly string[]> | undefined;
/** The languages you may speak. The window knows only the display language, often not the one you speak. */
async function maySpeak(): Promise<readonly string[]> {
  systemLanguages ??= (client!.api.voice.languages() as Promise<string[]>).catch(() => {
    systemLanguages = undefined;
    return [];
  });
  return likelyLanguages([navigator.language, ...(navigator.languages ?? []), ...(await systemLanguages)]);
}

/** Claude's part in this recording: none, start it with a language, ask which, or it can't (and that's said). */
type ClaudesPart = { readonly kind: 'none' | 'cant' } | { readonly kind: 'start'; readonly language: ClaudeLanguage } | { readonly kind: 'ask'; readonly languages: readonly string[] };
async function claudesPart(): Promise<ClaudesPart> {
  // Claude writes down one language at a time: a shortcut that takes any goes to the computer's own model, which tells them apart.
  if (itsLanguage === 'auto') return { kind: 'none' };
  const p = voicePrefs();
  // Only in the app: a browser's microphone may be on another computer than Beluga.
  if (!inApp() || !triesClaude({ model: p.voiceModel, mic: p.voiceMic, language: 'auto', locale: navigator.language })) return { kind: 'none' };
  if (p.voiceLanguage !== 'auto') {
    const language = claudeVoiceLanguage(p.voiceLanguage, navigator.language);
    return language ? { kind: 'start', language } : { kind: p.voiceModel === 'claude' && itsLanguage === undefined ? 'cant' : 'none' };
  }
  const languages = await maySpeak();
  if (languages.length < 2) return { kind: 'start', language: claudeVoiceLanguage('auto', languages[0] ?? navigator.language)! };
  // Asked only when Claude would write it down: the computer's own model tells the language itself.
  const its = await (client!.api.voice.claude() as Promise<ClaudeVoiceStatus>).catch(() => ({ available: false }));
  return its.available ? { kind: 'ask', languages } : { kind: 'cant' };
}

/** You may speak soon (pointing at the microphone, or you speak to Beluga often): Claude opens, not listening, so it starts at once. */
export function warmDictation(): void {
  if (!client || state.kind !== 'off') return;
  itsLanguage = undefined;
  void claudesPart()
    .then((c) => (c.kind === 'start' && state.kind === 'off' ? client!.api.voice.claudeWarm(c.language) : undefined))
    .catch(() => undefined);
}

function followClaude(id: string): void {
  const mine = run;
  let asked = 0;
  // Asked as the sound comes in, not by a timer: a window behind others has slow ones, and Claude
  // stops listening when nobody asks.
  const ask = (): void => {
    if (Date.now() - asked < WORDS_EVERY_MS) return;
    asked = Date.now();
    void (client!.api.voice.claudeWords(id) as Promise<{ text: string; listening: boolean }>).then(
      (w) => {
        if (mine !== run || state.kind !== 'listening' || writer !== 'claude') return;
        if (w.text) phrases = [{ id: 0, status: 'done', text: w.text, live: true }];
        showPhrases();
        // It stopped and couldn't go on (it does after a minute of silence, and every ten minutes): what it
        // has goes in. With nothing heard, go on: the recording here is written down at the end.
        if (!w.listening && w.text) void finishDictation();
      },
      () => undefined,
    );
  };
  writer = 'claude';
  claude = { id, ask };
}

/** Stopped: Claude's words. False: it has none. */
async function claudeWrites(id: string): Promise<boolean> {
  const mine = run;
  const its = await (client!.api.voice.claudeStop(id) as Promise<{ text: string }>).then((r) => cleanWords(r.text), () => '');
  if (mine !== run) return true;
  // Nothing at the end, and nothing here to write it down from: the words it showed so far.
  const text = its || (held.length ? '' : joinPhrases(phrases.map((x) => x.text)));
  if (!text) return false;
  phrases = [{ id: 0, status: 'done', text }];
  showPhrases();
  return true;
}

/** The first time Claude writes it down, say where what you say goes, and how to keep it here. */
function sayOnce(): void {
  if (getPrefs().voiceClaudeTold || only) return;
  setPrefs({ voiceClaudeTold: true });
  client?.store.dispatch({ type: 'toast', text: `Claude writes down what you say now, so the sound goes to Anthropic. To keep it on ${thisComputer()}, pick another model in Settings › Voice.`, level: 'info' });
}

/** Claude doesn't write this one down: said in Beluga's window, and on the pill when it ends (VoicePillWindow.tsx, dictation-away.ts). */
function sayInstead(why: string, short: string, model: LocalModel): void {
  // The pill has room for some fifty letters.
  note = `${short}: ${writerName(model)} wrote it`;
  if (!only) client?.store.dispatch({ type: 'toast', text: `${why} ${writerName(model)} writes it down on ${thisComputer()} instead.`, level: 'info' });
}
/** What Claude's absence from this dictation was put down to, if it was. */
export const dictationNote = (): string | undefined => note;

/** Why Claude can't be used here at all. Any other reason is something that went wrong this time. */
const STANDING: ReadonlySet<string> = new Set(['signed_out', 'not_subscription', 'old', 'missing', 'computer']);
/** Claude can't listen: said once for each reason, until it can again. */
let saidWhy: string | undefined;
async function sayWhyNot(model: LocalModel): Promise<void> {
  const mine = run;
  const status: ClaudeVoiceStatus = await (client!.api.voice.claude() as Promise<ClaudeVoiceStatus>).catch(() => ({ available: false }));
  if (mine !== run) return;
  const p = getPrefs();
  const why = claudeCant(status, { language: p.voiceLanguage, locale: navigator.language });
  if (why === saidWhy) return;
  saidWhy = why;
  // You left the choice to Beluga: that you don't use Claude here isn't news every day. That it failed is.
  if (p.voiceModel !== 'claude' && (!status.why || STANDING.has(status.why))) {
    if (why === p.voiceClaudeCant) return;
    setPrefs({ voiceClaudeCant: why });
  }
  sayInstead(why, 'Claude couldn’t listen', model);
}
function claudeCan(): void {
  saidWhy = undefined;
  if (getPrefs().voiceClaudeCant) setPrefs({ voiceClaudeCant: '' });
}

/* ---------- Start, stop ---------- */

async function openMicrophone(mine: number): Promise<boolean> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: dictationAudio(getPrefs().voiceMic) });
  // Esc while the system asked for the microphone.
  if (mine !== run) {
    for (const t of stream.getTracks()) t.stop();
    return false;
  }
  const ctx = new AudioContext();
  void ctx.resume().catch(() => undefined);
  const source = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(1024, 1, 1);
  const resample = new Resampler(ctx.sampleRate);
  const c = (cutter = new PhraseCutter());
  let spokeAt = performance.now();
  c.onFrame = (level, speaking) => {
    if (speaking) spokeAt = performance.now();
    wave.push({ level, speaking, at: performance.now() });
    if (wave.length > WAVE_KEEP) wave = wave.slice(-WAVE_KEEP);
  };
  node.onaudioprocess = (e) => {
    const at16 = resample.push(e.inputBuffer.getChannelData(0));
    recorded.push(at16);
    for (const cut of c.push(at16)) phraseCut(cut);
    claude?.ask();
    if (writer === 'local' && state.kind === 'listening') draft?.heard(c.underway);
    for (const f of soundSubs) f();
    if (performance.now() - spokeAt > FORGOTTEN_MS) forgotten();
  };
  source.connect(node);
  node.connect(ctx.destination);
  rec = { stream, ctx, node };
  return true;
}

/** Start listening, into the box you're in (or `prefer`). `reach`: Beluga, when it's still connecting. `language`: spoken in this one. */
export async function startDictation(prefer?: HTMLTextAreaElement | null, reach?: Promise<SocketClient>, language?: string): Promise<void> {
  if (state.kind !== 'off' || (!client && !reach)) return;
  goInto(pickTarget(prefer));
  begin(reach, language);
}

/** Speak into a page in a frame, whose fields this window can't see (plugins/page-powers.ts). It shows at its field, else on the pill. False: it is listening already. */
export function dictateInto(put: (words: string) => boolean, shows?: () => boolean): boolean {
  if (state.kind !== 'off' || !client) return false;
  goInto({ el: () => null, send: () => undefined, channel: () => undefined, key: () => undefined, anywhere: { field: undefined, put, ...(shows ? { shows } : {}) } });
  begin();
  return true;
}
/** What was said so far, the last words still changing. */
export const wordsSoFar = (): string => (state.kind === 'listening' || state.kind === 'writing' ? joinPhrases(state.phrases.map((x) => x.text)) : '');

/** Listening, into where it was going (`into`). */
function begin(reach?: Promise<SocketClient>, language?: string): void {
  itsLanguage = language;
  reaching = reach;
  const mine = ++run;
  const model = LOCAL_MODEL;
  queue = Promise.resolve();
  phrases = [];
  spans = new Map();
  held = [];
  wave = [];
  claude = undefined;
  draft = undefined;
  told = undefined;
  note = undefined;
  whyFailed = undefined;
  asks = false;
  recorded = new Recorded();
  writer = 'opening';
  set({ kind: 'getting', model, progress: 0 });

  // Both at once: the microphone here, and Claude's.
  const mic = openMicrophone(mine);
  /** You haven't stopped it, with esc or by being done. */
  const opens = (): boolean => mine === run && state.kind === 'getting';
  const listen = (): void => {
    if (opens() && rec) set({ kind: 'listening', since: Date.now(), phrases: phrasesNow() });
  };
  const beluga = async (): Promise<void> => {
    if (reach) client = await reach;
    const api = client!.api;
    const its = await claudesPart();
    if (!opens()) return;
    if (its.kind === 'ask') {
      cancelDictation();
      return set({ kind: 'language', languages: its.languages });
    }
    const id = its.kind === 'start' ? await (api.voice.claudeStart(its.language) as Promise<{ id: string }>).then((r) => r.id, () => undefined) : undefined;
    // Esc, or stopped already, while Claude opened: its microphone closes.
    if (!opens()) {
      if (id && mine === run) void api.voice.claudeCancel().catch(() => undefined);
      return;
    }
    if (id) {
      if (!(await mic) || !opens()) return;
      followClaude(id);
      claudeCan();
      sayOnce();
      return listen();
    }
    const language = voicePrefs().voiceLanguage;
    if (!voiceKnows(model, language)) return fail(its.kind !== 'none' ? `Claude can’t listen now, and ${writerName(model)} on ${thisComputer()} writes down only ${TINYASR_KNOWS}.` : `${writerName(model)} writes down only ${TINYASR_KNOWS}. Pick Claude or another language in Settings › Voice.`);
    if (its.kind !== 'none') void sayWhyNot(model);
    if (!(await modelReady(model, opens, (c) => set({ kind: 'getting', ...c })))) return;
    // Loaded while you begin to speak.
    void api.voice.prepare().catch(() => undefined);
    if (!(await mic) || !opens()) return;
    localWrites();
    listen();
  };
  const fail = (error: string): void => {
    // Being written down already: that says what went wrong.
    if (!opens()) return;
    // You spoke while it got ready: that isn't lost.
    if (rec && heardSpeech()) {
      lastPhrase();
      return keepRecording(error);
    }
    cancelDictation();
    set({ kind: 'off', error });
  };
  mic.catch((e: unknown) => {
    const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    fail(denied ? `Beluga can’t use the microphone: allow it in ${microphoneSettings()}` : `Couldn’t start listening: ${errorText(e)}`);
  });
  beluga().catch((e: unknown) => fail(`Couldn’t get ${VOICE_MODELS[model].label}: ${errorText(e)}`));
}

/** The language you speak: kept (Settings › Voice changes it), and it listens. */
function pickLanguage(code: string, reach?: Promise<SocketClient>): void {
  if (state.kind !== 'language' || !state.languages.includes(code)) return;
  setPrefs({ voiceLanguage: code });
  begin(reach);
}

/** Start, after asking who writes it down when that was never picked (and Claude could). */
async function startOrAsk(prefer?: HTMLTextAreaElement | null): Promise<void> {
  const p = getPrefs();
  if (client && inApp() && !only && !p.voicePicked && p.voiceModel === 'suggested') {
    const box = pickTarget(prefer);
    const its = await (client.api.voice.claude() as Promise<{ available: boolean }>).catch(() => ({ available: false }));
    if (state.kind !== 'off') return;
    if (!box.anywhere && its.available) {
      goInto(box);
      keyDownAt = undefined;
      return set({ kind: 'off', asking: true });
    }
  }
  return startDictation(prefer);
}

/** Your answer: kept (Settings › Voice changes it), and it starts listening. */
export function pickWriter(by: VoiceWriter): void {
  const el = into?.el();
  setPrefs({ voiceModel: by, voicePicked: true, ...(by === 'claude' ? { voiceClaudeTold: true } : {}) });
  set({ kind: 'off' });
  void startDictation(el);
}
export const writerName = (by: VoiceWriter): string => (by === 'claude' ? 'Claude' : VOICE_MODELS[by].label);

/** Something was said: words, or enough sound for one. */
const heardSpeech = (): boolean => phrases.length > 0 || Boolean(draft?.text) || held.length > 0 || (cutter?.underway.speechMs ?? 0) >= 450;

/** Stop listening; when the last phrases are written down, the words go in (and are sent, when asked or set). */
export async function finishDictation(opts: { send?: boolean } = {}): Promise<void> {
  if (state.kind === 'getting') return cancelDictation();
  if (state.kind === 'writing' && opts.send && !state.asks) return set({ ...state, send: true });
  if (state.kind !== 'listening' || !client) return;
  // How long you spoke, and where, for your stats (the Usage tab): only the time, never the words.
  const spokeMs = Math.min(3_600_000, Math.round(Date.now() - state.since));
  const spokeIn = place?.channel;
  if (spokeMs > 0) void client.api.stats.note({ kind: 'dictation', ms: spokeMs, ...(spokeIn ? { channel: spokeIn } : {}) }).catch(() => undefined);
  await endRecording(opts.send ?? getPrefs().voiceSend);
}

/** The microphone closes, and what it heard since the last pause is the last phrase. */
function lastPhrase(): void {
  stopRecording();
  const last = cutter?.end();
  cutter = undefined;
  if (last) phraseCut(last);
}

async function endRecording(send: boolean): Promise<void> {
  lastPhrase();
  // Claude hadn't opened yet: it heard none of it.
  if (writer === 'opening') void client?.api.voice.claudeCancel().catch(() => undefined);
  set({ kind: 'writing', phrases: phrasesNow(), send, ...(asks ? { asks } : {}) });
  await writeRest();
}

/** What isn't written down yet, then all of it goes where it should. Whatever fails, the recording is kept. */
async function writeRest(): Promise<void> {
  const mine = run;
  try {
    if (!client && reaching) client = await reaching;
    if (mine !== run) return;
    if (writer !== 'local') {
      const c = claude;
      claude = undefined;
      if (!c || !(await claudeWrites(c.id))) {
        if (mine !== run) return;
        // Nothing from Claude, though you spoke: the recording here, by the computer's own model (it may come first).
        if (held.length) {
          if (c) sayInstead('Claude gave no words back.', 'No words from Claude', LOCAL_MODEL);
          if (!(await modelToWrite(mine))) return;
        }
        localWrites();
        showPhrases();
      }
    }
    await queue;
  } catch (e) {
    if (mine === run) keepRecording(errorText(e));
    return;
  }
  if (mine === run && state.kind === 'writing') await land(state.send);
}

/** It couldn't be written down: the recording stays for another try, until you let it go. */
function keepRecording(why?: string): void {
  askedAt = Date.now();
  set({ kind: 'failed', words: joinPhrases(phrases.map((x) => x.text)), ...(why ? { why } : {}) });
}
function askToKeep(words: string): void {
  askedAt = Date.now();
  set({ kind: 'kept', words, ...(note ? { note } : {}) });
}

/** Once more, the parts that failed. They're never sent by themselves then: you may have gone on since. */
async function retryDictation(reach?: Promise<SocketClient>): Promise<void> {
  if (state.kind !== 'failed') return;
  const mine = run;
  whyFailed = undefined;
  set({ kind: 'writing', phrases, send: false, ...(asks ? { asks } : {}) });
  try {
    if (reach) client = await reach;
    if (mine !== run) return;
    if (writer === 'local') {
      if (!(await modelToWrite(mine))) return;
      const again = phrases.filter((x) => x.status === 'failed').map((x) => x.id);
      phrases = phrases.map((x) => (again.includes(x.id) ? { ...x, status: 'writing' } : x));
      for (const id of again) writePhrase(id);
    }
  } catch (e) {
    if (mine === run) keepRecording(errorText(e));
    return;
  }
  await writeRest();
}

/** All of it is written down: the words go in, or are asked about. */
async function land(send: boolean): Promise<void> {
  const mine = run;
  const target = into;
  const over = (its: Omit<Extract<DictationState, { kind: 'off' }>, 'kind'> = {}): void => set({ kind: 'off', ...its, ...(note ? { note } : {}) });
  if (phrases.some((x) => x.status === 'failed')) return keepRecording(whyFailed);
  const words = joinPhrases(phrases.map((x) => x.text));
  if (!target) return over();
  if (asks) return words ? askToKeep(words) : over();
  if (!words) return over({ error: 'Didn’t catch that. Try again a little closer to the microphone.' });
  if (target.take) {
    over();
    return target.take(words);
  }
  if (target.anywhere) {
    if (target.anywhere.put ? target.anywhere.put(words) : putAnywhere(words, target.anywhere.field)) return over({ ended: 'field' });
    const copied = await copyText(words).then(() => true, () => false);
    if (mine !== run) return;
    // Not even there: they're kept in front of you.
    return copied ? over({ ended: 'copied' }) : askToKeep(words);
  }
  const box = home();
  const el = box?.el();
  if (!box || !el) {
    // You're somewhere else: they wait for that chat's box, unsent.
    if (place?.key === undefined) return over({ error: 'That chat closed before it was written down' });
    const had = waiting.get(place.key);
    waiting.set(place.key, had ? `${had} ${words}` : words);
    return over({ ended: 'box' });
  }
  const at = placeIn(el);
  const before = el.value.slice(0, at.start);
  const after = el.value.slice(at.end);
  const said = spoken(before, words);
  insertText(el, said, at);
  // All of it is in the box now; its last letters still come in over it.
  const value = before + said + after;
  const landed: Landed | undefined = el.value === value ? { value, caret: before.length + said.length, before, words, after } : undefined;
  over({ ended: send ? 'sent' : 'box', ...(landed ? { landed } : {}) });
  // After React has the words in its state. A window you can't see draws no frames.
  if (!send) return;
  if (document.hasFocus()) requestAnimationFrame(() => box.send());
  else setTimeout(() => box.send(), 50);
}

/** A question this new wasn't what you pressed esc for. */
const JUST_ASKED_MS = 600;

/** Esc (or its button): it stops, and nothing you said is lost. Said, or being written down: its words are asked about. Asked already: it's let go. */
export function stopDictation(): void {
  if (state.kind === 'writing') {
    asks = true;
    if (!state.asks) set({ ...state, asks });
    return;
  }
  if ((state.kind === 'kept' || state.kind === 'failed') && Date.now() - askedAt < JUST_ASKED_MS) return;
  if ((state.kind !== 'listening' && state.kind !== 'getting') || !heardSpeech()) return cancelDictation();
  asks = true;
  keyDownAt = undefined;
  void (state.kind === 'listening' ? finishDictation({ send: false }) : endRecording(false));
}

/** Nobody has spoken for minutes. In a box, the words go in (never sent); over another app they'd land wherever you are by then, so it asks. */
function forgotten(): void {
  if (state.kind !== 'listening') return;
  if (!only) return void finishDictation({ send: false });
  stopDictation();
}

/** Words finished already, asked about as esc does (you stopped what was being made of them). */
export function askAbout(words: string): void {
  if (state.kind === 'off') askToKeep(words);
}

/** Your answer to what it asks, here or on the pill. `reach`: the way to Beluga, from a window that may have lost it. */
export function answerDictation(answer: DictationAnswer, reach?: Promise<SocketClient>): void {
  if (answer === 'copy') return copyKept();
  if (answer === 'drop') return cancelDictation();
  if (answer === 'retry') return void retryDictation(reach);
  pickLanguage(answer.slice('language:'.length), reach);
}

/** The words it asks about: on the clipboard. */
function copyKept(): void {
  if (state.kind !== 'kept' && state.kind !== 'failed') return;
  const { words } = state;
  if (!words) return;
  cancelDictation();
  void copyText(words).then(
    () => client?.store.dispatch({ type: 'toast', text: 'Copied what you said', level: 'info' }),
    () => askAbout(words),
  );
}

export function cancelDictation(): void {
  stopRecording();
  // Also one still opening: its microphone never outlives this.
  asks = false;
  if (goesOn() && writer !== 'local') void client?.api.voice.claudeCancel().catch(() => undefined);
  run++;
  claude = undefined;
  held = [];
  draft = undefined;
  writer = 'local';
  cutter = undefined;
  phrases = [];
  spans = new Map();
  recorded = new Recorded();
  keyDownAt = undefined;
  set({ kind: 'off' });
}

/** The mic button: start, or write it in. */
export function toggleDictation(prefer?: HTMLTextAreaElement | null): void {
  if (state.kind === 'off') void startOrAsk(prefer);
  else if (state.kind === 'listening') void finishDictation();
  else if (state.kind === 'getting') cancelDictation();
}

export const clearDictationError = (): void => {
  if (state.kind === 'off' && (state.error || state.asking)) set({ kind: 'off' });
};

/** The bar's words for the model coming. */
export const gettingLine = (s: Coming): string =>
  s.progress > 0 ? `Getting ${VOICE_MODELS[s.model].label} on ${thisComputer()} · ${Math.round(s.progress * 100)}% of ${voiceSize(TINYASR_BYTES)}, once` : 'Getting ready…';

/* ---------- The shortcut ---------- */

/** Return and esc are the dictation's in its own chat. On another page, or in another chat's box beside it, they're what they always are there. */
const keysAreIts = (): boolean => (dictatingBoxless() || homeShows()) && ![...targets].some((t) => t.el() && t.el() === document.activeElement && !isHome(t.el()));

/** The shortcut pressed: start (and note when, for push-to-talk), or, listening already, write it in. */
function shortcutDown(): void {
  if (state.kind === 'off') {
    keyDownAt = Date.now();
    void startOrAsk();
  } else if (state.kind === 'listening') {
    keyDownAt = undefined;
    void finishDictation();
  } else if (state.kind === 'failed') void retryDictation();
  else if (state.kind === 'getting') cancelDictation();
}
/** Let go after holding it: push-to-talk, so it's written in now. A tap keeps listening. */
function shortcutUp(): void {
  const held = keyDownAt !== undefined && Date.now() - keyDownAt >= HOLD_MS;
  keyDownAt = undefined;
  if (!held) return;
  if (state.kind === 'listening') void finishDictation();
  // Let go while it was still getting ready: nothing was said yet.
  else if (state.kind === 'getting') cancelDictation();
}

/** The two ways to own the shortcut everywhere (this window, the pill) take turns: one lets go before the other takes it. */
let keysTurn: Promise<unknown> = Promise.resolve();
const inTurn = (f: () => Promise<unknown>): Promise<unknown> => (keysTurn = keysTurn.catch(() => undefined).then(f));

const shortcutTaken = (shortcut: string, e: unknown): void => client?.store.dispatch({ type: 'toast', text: `The talk shortcut ${accelLabel(shortcut)} couldn’t be set for every app (another app may use it): ${errorText(e)}`, level: 'warn' });

/** Mounted once (App): the API, the in-window shortcut, ↩ and esc while listening, and From any app. */
export function useDictationSetup(c: SocketClient): void {
  client = c;
  const prefs = usePrefs();
  const accel = prefs.voiceShortcut ? parseAccel(prefs.voiceShortcut) : undefined;
  const everywhere = prefs.voiceAnyApp && inApp() && Boolean(accel);
  // While Settings records a shortcut, the computer-wide ones let go: a press of one would never reach it.
  const recording = useRecording();
  const global = everywhere && !recording;
  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      // Settings › Keyboard is recording a shortcut: the keys are its.
      if (isRecording()) return;
      if (state.kind === 'off' && state.asking && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        return clearDictationError();
      }
      if (state.kind !== 'off' && (state.kind === 'getting' || keysAreIts())) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          // Held down, it would answer the question it brings up.
          return e.repeat ? undefined : stopDictation();
        }
        if (e.key === 'Enter' && (state.kind === 'kept' || state.kind === 'failed') && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          return e.repeat ? undefined : answerDictation(state.kind === 'kept' ? 'copy' : 'retry');
        }
        if (e.key === 'Enter' && (state.kind === 'listening' || state.kind === 'writing') && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          // ⌘↩ sends it, even while the last phrase is still being written down.
          return void finishDictation(e.metaKey || e.ctrlKey ? { send: true } : {});
        }
      }
      if (!accel || global || e.repeat || !matchesAccel(accel, e)) return;
      e.preventDefault();
      e.stopPropagation();
      shortcutDown();
    };
    const up = (e: KeyboardEvent): void => {
      if (accel && !global && e.code === accel.code) shortcutUp();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  }, [accel?.code, accel?.cmd, accel?.ctrl, accel?.alt, accel?.shift, global]);

  // From any app, into Beluga: the system hands Beluga the shortcut wherever you are; it comes forward and listens.
  useEffect(() => {
    if (!global || prefs.voicePill) return;
    const shortcut = prefs.voiceShortcut;
    let alive = true;
    let registered = false;
    void inTurn(async () => {
        const { register } = await import('@tauri-apps/plugin-global-shortcut');
        if (!alive) return;
        await register(shortcut, (ev) => {
          if (isRecording()) return;
          if (ev.state === 'Pressed') {
            void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
              const w = getCurrentWindow();
              await w.unminimize().catch(() => undefined);
              await w.show().catch(() => undefined);
              await w.setFocus().catch(() => undefined);
            });
            shortcutDown();
          } else shortcutUp();
        });
        registered = true;
      })
      .catch((e: unknown) => shortcutTaken(shortcut, e));
    return () => {
      alive = false;
      void inTurn(async () => {
        if (registered) await (await import('@tauri-apps/plugin-global-shortcut')).unregister(shortcut);
      }).catch(() => undefined);
    };
  }, [global, prefs.voicePill, prefs.voiceShortcut]);

  // From any app, where you're typing: the pill (src/voicepill). In this window it's the box, as ever.
  useEffect(() => {
    if (!inApp()) return;
    const shortcut = global && prefs.voicePill ? prefs.voiceShortcut : null;
    void inTurn(async () => (await import('@tauri-apps/api/core')).invoke('set_voice_pill', { shortcut })).catch((e: unknown) => shortcut && shortcutTaken(shortcut, e));
  }, [global, prefs.voicePill, prefs.voiceShortcut]);

  // Where the pill sits and how large it is; its page draws the rest from the same settings.
  const look = prefs.voiceLook;
  useEffect(() => {
    if (!inApp()) return;
    const its = { top: look.side === 'top', across: look.align === 'left' ? 0 : look.align === 'right' ? 1 : 0.5, lift: pillLift(look), scale: pillScale(look) };
    void inTurn(async () => (await import('@tauri-apps/api/core')).invoke('set_voice_look', { look: its })).catch(() => undefined);
  }, [look.side, look.align, look.lift, look.size]);

  // Your own talk shortcuts: held for every app, and the pill's whatever is in front.
  const own = JSON.stringify(recording ? [] : prefs.voiceActions.filter(actionReady).map((a) => ({ id: a.id, shortcut: a.shortcut })));
  useEffect(() => {
    if (!inApp()) return;
    void inTurn(async () => {
      const refused = await (await import('@tauri-apps/api/core')).invoke<string[]>('set_voice_actions', { actions: JSON.parse(own) as unknown });
      for (const a of getPrefs().voiceActions) if (refused.includes(a.id)) shortcutTaken(a.shortcut, 'the system refused it');
    }).catch(() => undefined);
  }, [own]);

  // The app's shell passes the shortcut on: pressed in this window, or anywhere while this window's dictation shows in the pill.
  useEffect(() => {
    if (!inApp()) return;
    let off: (() => void) | undefined;
    let gone = false;
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      off = await listen<'down' | 'up' | DictationAnswer>('voice-pill-key', ({ payload }) => {
        // Your answer on the pill to what this window asks.
        if (payload !== 'down' && payload !== 'up') return answerDictation(payload);
        if (isRecording()) return;
        if (payload === 'down') shortcutDown();
        else shortcutUp();
        // Only what's sent to this window: without a target it hears the pill's keys too, and both listen.
      }, { target: 'main' });
      if (gone) off();
    });
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  // The language picked on the pill, in its own window.
  useEffect(followVoiceAnswers, []);

  useDictationAway(everywhere ? undefined : prefs.voiceShortcut || undefined);

  // One Claude stays ready while you use it to speak (it holds about 180 MB): said again now and then,
  // so it goes by itself once Beluga's window has.
  const ready = inApp() && (prefs.voiceClaudeTold || everywhere);
  useEffect(() => {
    if (!ready) return;
    warmDictation();
    const t = setInterval(warmDictation, KEEP_READY_MS);
    return () => clearInterval(t);
  }, [ready, prefs.voiceModel, prefs.voiceMic, prefs.voiceLanguage]);

  // Errors fade after a while.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const f = (): void => {
      if (t) clearTimeout(t);
      if (state.kind === 'off' && state.error) t = setTimeout(clearDictationError, 6000);
    };
    subs.add(f);
    return () => {
      subs.delete(f);
      if (t) clearTimeout(t);
    };
  }, []);
}
