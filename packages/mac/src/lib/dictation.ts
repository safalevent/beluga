import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { TranscriptView, VoiceMacView } from '@beluga/companion/protocol.js';
import { claudeVoiceLanguage, triesClaude } from '@beluga/shared/claude-voice.js';
import { suggestVoice, VOICE_MODELS, type VoiceModelId, voiceKnows, voiceSize } from '@beluga/shared/voice-models.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { claudeCant, type ClaudeVoiceStatus } from './claude-voice-words.js';
import { copyText } from './copy.js';
import { insertText } from '../chat/paste-paths.js';
import { inApp } from './boot.js';
import { getPrefs, setPrefs, usePrefs, type UiPrefs } from './prefs.js';
import { FORGOTTEN_MS, joinPhrases, PhraseCutter, promptFrom, Recorded, Resampler } from '@beluga/shared/voice-phrases.js';
import { useDictationAway } from './dictation-away.js';
import { pillLift, pillScale } from '../voicepill/pill-look.js';
import { actionReady } from '../voicepill/voice-actions.js';
import { draftWith, PhraseDraft } from './dictation-draft.js';
import { accelLabel, cleanWords, dictationAudio, HOLD_MS, matchesAccel, parseAccel, spoken, wavFromFloats } from './dictation-model.js';
import { isRecording, useRecording } from './shortcuts.js';
import { microphoneSettings, thisComputer } from './os-words.js';

/**
 * Speak instead of typing (BLG-145): the microphone beside Send, and the talk shortcut (Settings ›
 * Voice). The window records (getUserMedia, from the microphone picked there), and each pause cuts a phrase (BLG-160) that the daemon
 * writes down on the Mac's GPU at once (voice.transcribe: Whisper Turbo or Parakeet, the phone's On
 * your Mac engine), in order, while you keep talking; so when you stop, the words are ready. They go
 * in at the cursor of the box you were in, to read over; or, with Send right away, they're sent.
 * The phrase you're still saying shows too, written down again as it grows (dictation-draft.ts).
 *
 * Signed in to Claude, Claude Code's own dictation writes it down instead (src/agent/claude-voice.ts).
 * It opens the microphone itself, so one Claude is kept open and ready for you: it
 * listens a tenth of a second after the click, and "listening" shows only once it does. The window
 * records too: when Claude can't, or hears nothing, the computer's own model writes down all of it.
 *
 * The shortcut: hold it and talk, let go to write it in; or tap it, talk, then ↩ (or the shortcut
 * again). ⌘↩ writes it in and sends it whatever the setting; esc throws it away. "From any app"
 * registers it with macOS, so it brings Beluga forward and listens from wherever you are.
 *
 * It belongs to the chat it began in, not to the text field on screen: go to another page or another
 * app and it listens on, shown by the pill over the screen (dictation-away.ts); come back and the
 * message box shows it again. Finished while you're away, the words wait in that chat's box.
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
export type VoiceWriter = 'claude' | VoiceModelId;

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
  | { readonly kind: 'off'; readonly error?: string; readonly asking?: boolean; readonly landed?: Landed; /** Where the words just went: the message box, or sent. */ readonly ended?: 'box' | 'sent' }
  | { readonly kind: 'getting'; readonly model: VoiceModelId; readonly progress: number }
  | { readonly kind: 'listening'; readonly since: number; readonly phrases: readonly Phrase[] }
  /** Stopped: the last phrases are being written down (then they go in, or are sent). */
  | { readonly kind: 'writing'; readonly phrases: readonly Phrase[]; readonly send: boolean }
  /** Stopped with esc: the words, until you say whether to copy them or let them go. */
  | { readonly kind: 'kept'; readonly words: string; /** You may be away: it waits for as long as it takes. */ readonly waits: boolean };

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
  if (!into || into.take) return into;
  if (place?.key === undefined) return into.el()?.isConnected ? into : undefined;
  return [...targets].find((t) => t.key() === place!.key && t.el()?.isConnected);
}
const isHome = (el: HTMLTextAreaElement | null): boolean => Boolean(el) && home()?.el() === el;
/** The box it writes into can be seen in this window now. */
export const homeShows = (): boolean => (home()?.el()?.getClientRects().length ?? 0) > 0;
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

export const dictatingInto = (el: HTMLTextAreaElement | null): boolean => state.kind !== 'off' && state.kind !== 'kept' && isHome(el);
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

/** The words esc stopped, asked about at this box. */
export const keptIn = (el: HTMLTextAreaElement | null): string | undefined => (state.kind === 'kept' && isHome(el) ? state.words : undefined);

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

let only: Target | undefined;
/** This window has no boxes: every word goes to `take` (the pill over other apps, src/voicepill). */
export function dictateTo(take: (words: string) => void): void {
  only = { el: () => null, send: () => undefined, channel: () => undefined, key: () => undefined, take };
}
/** The way to Beluga, when it isn't there yet (the pill records first and connects meanwhile). */
export function dictateThrough(c: SocketClient): void {
  client = c;
}

/** The box you're in, else the one you were last in, else the first on screen (the chat's). */
function pickTarget(prefer?: HTMLTextAreaElement | null): Target | undefined {
  if (only) return only;
  const live = [...targets].filter((t) => t.el()?.isConnected && !t.el()?.disabled);
  return live.find((t) => t.el() === prefer) ?? live.find((t) => t.el() === document.activeElement) ?? (lastTarget && live.includes(lastTarget) ? lastTarget : undefined) ?? live[0];
}

/* ---------- The model ---------- */

/** The model the setting means: Parakeet only for a language it knows (never for 'auto', which may be Turkish). */
export function voiceModelOf(p: Pick<UiPrefs, 'voiceModel' | 'voiceLanguage'>): VoiceModelId {
  const m: VoiceModelId = p.voiceModel === 'suggested' || p.voiceModel === 'claude' ? (suggestVoice({ macVoice: true, language: p.voiceLanguage }) === 'mac-fast' ? 'parakeet' : 'whisper-turbo') : p.voiceModel;
  return voiceKnows(m, p.voiceLanguage) ? m : 'whisper-turbo';
}

/** The language of this recording, when it isn't the one in Settings (a talk shortcut of your own). */
let itsLanguage: string | undefined;
const voicePrefs = (): UiPrefs => (itsLanguage === undefined ? getPrefs() : { ...getPrefs(), voiceLanguage: itsLanguage });

let client: SocketClient | undefined;
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The model's here, or comes now (the bar shows how far; esc stops waiting): → it's ready. */
async function modelReady(model: VoiceModelId): Promise<boolean> {
  const api = client!.api;
  let v = (await api.voice.models()) as VoiceMacView;
  const here = (x: VoiceMacView) => x.models.find((m) => m.model === model);
  parakeetHere = v.models.some((m) => m.model === 'parakeet' && m.ready);
  if (here(v)?.ready) return true;
  set({ kind: 'getting', model, progress: 0 });
  v = (await api.voice.prepare(model)) as VoiceMacView;
  for (;;) {
    const m = here(v);
    if (m?.ready) return true;
    if (m?.error && m.progress === undefined) throw new Error(m.error);
    if (state.kind !== 'getting') return false;
    set({ kind: 'getting', model, progress: m?.progress ?? 0 });
    await new Promise((r) => setTimeout(r, 800));
    if (state.kind !== 'getting') return false;
    v = (await api.voice.models()) as VoiceMacView;
  }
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
/** The shortcut went down at (push-to-talk if it's held past HOLD_MS). */
let keyDownAt: number | undefined;

/** Esc stopped it: its words are asked about, not written in. */
let asks = false;
/** It stopped because nobody spoke for a while. */
let waits = false;
/** Who writes this one down: not known yet (Claude is opening), Claude, or the computer's own model. */
let writer: 'opening' | 'claude' | 'local' = 'local';
/** The phrases cut while it isn't the computer's own model: for when it has to after all. */
let held: Array<{ readonly from: number; readonly to: number }> = [];
/** Claude listening now: its id, and asking for its words. */
let claude: { readonly id: string; readonly ask: () => void } | undefined;

const WORDS_EVERY_MS = 250;
const KEEP_READY_MS = 4 * 60_000;

/** The phrase you're still saying, when the computer's own model writes. */
let draft: PhraseDraft | undefined;
/** The language Whisper heard in this recording, and whether Parakeet is here to write the drafts. */
let told: string | undefined;
let parakeetHere = false;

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
async function transcribePart(from: number, to: number, prompt?: string, by?: { readonly model: VoiceModelId; readonly language: string }): Promise<string> {
  const p = voicePrefs();
  const its = by ?? { model: voiceModelOf(p), language: p.voiceLanguage };
  const mine = run;
  const wav = wavFromFloats(recorded.slice(from, to));
  let bin = '';
  for (let i = 0; i < wav.length; i += 0x8000) bin += String.fromCharCode(...wav.subarray(i, i + 0x8000));
  const r = (await client!.api.voice.transcribe(btoa(bin), { ...its, ...(prompt ? { prompt } : {}) })) as TranscriptView;
  if (mine === run && its.language === 'auto' && r.language) told = r.language;
  return cleanWords(r.text);
}

/** The words before the phrase after `written` others, as Whisper's prompt. */
const promptAfter = (written: number): string | undefined => promptFrom(joinPhrases(phrases.slice(0, written).map((x) => x.text)));

/** Drafts of the phrases of this recording. */
function newDraft(): PhraseDraft {
  const mine = run;
  return new PhraseDraft(
    (from, to) => {
      const p = voicePrefs();
      return transcribePart(from, to, promptAfter(phrases.length), draftWith({ model: voiceModelOf(p), language: p.voiceLanguage, told, parakeetHere }));
    },
    () => {
      if (mine === run) showPhrases();
    },
  );
}

/** A phrase cut out: written down after the ones before it (with their words as Whisper's prompt). */
function writeDown(from: number, to: number): void {
  const mine = run;
  const id = phrases.length;
  // Its draft stays in its place until then.
  const sofar = draft?.end();
  phrases = [...phrases, { id, status: 'writing', ...(sofar ? { text: sofar, live: true } : {}) }];
  showPhrases();
  queue = queue.then(async () => {
    if (mine !== run || !client) return;
    const text = await transcribePart(from, to, promptAfter(id)).catch(() => undefined);
    if (mine !== run) return;
    recorded.forget(to);
    // Failed, its draft is better than nothing (and it's said that a part is missing).
    const its = text ?? sofar;
    phrases = phrases.map((x) => (x.id === id ? { id, status: text === undefined ? 'failed' : 'done', ...(its ? { text: its } : {}) } : x));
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
  draft = newDraft();
  const kept = held;
  held = [];
  for (const h of kept) writeDown(h.from, h.to);
}

/* ---------- Claude's own dictation ---------- */

type ClaudeLanguage = Parameters<SocketClient['api']['voice']['claudeStart']>[0];
/** The language Claude is told, when it's Claude that should write it down. */
function claudeLanguage(): ClaudeLanguage | undefined {
  // Claude writes down one language at a time: a shortcut that takes any goes to Whisper, which tells them apart.
  if (itsLanguage === 'auto') return undefined;
  const p = voicePrefs();
  const its = { model: p.voiceModel, mic: p.voiceMic, language: p.voiceLanguage, locale: navigator.language };
  // Only in the app: a browser's microphone may be on another computer than Beluga.
  return inApp() && triesClaude(its) ? (claudeVoiceLanguage(its.language, its.locale) as ClaudeLanguage) : undefined;
}

/** You may speak soon (pointing at the microphone, or you speak to Beluga often): Claude opens, not listening, so it starts at once. */
export function warmDictation(): void {
  const language = claudeLanguage();
  if (language && client && state.kind === 'off') void client.api.voice.claudeWarm(language).catch(() => undefined);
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
  const text = await (client!.api.voice.claudeStop(id) as Promise<{ text: string }>).then((r) => cleanWords(r.text), () => '');
  if (mine !== run) return true;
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

/** You picked Claude and it can't: said once for each reason, with who writes it down instead. */
let saidWhy: string | undefined;
async function sayWhyNot(model: VoiceModelId): Promise<void> {
  const p = getPrefs();
  if (p.voiceModel !== 'claude' || only) return;
  const status = await (client!.api.voice.claude() as Promise<ClaudeVoiceStatus>).catch(() => ({ available: false }));
  const why = claudeCant(status, { language: p.voiceLanguage, locale: navigator.language });
  if (why === saidWhy) return;
  saidWhy = why;
  client?.store.dispatch({ type: 'toast', text: `${why} ${writerName(model)} writes it down on ${thisComputer()} instead.`, level: 'info' });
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
  itsLanguage = language;
  const box = pickTarget(prefer);
  if (!box) return set({ kind: 'off', error: 'Open a chat to speak into' });
  goInto(box);
  const mine = ++run;
  const model = voiceModelOf(voicePrefs());
  const claudes = claudeLanguage();
  queue = Promise.resolve();
  phrases = [];
  held = [];
  wave = [];
  claude = undefined;
  draft = undefined;
  told = undefined;
  asks = false;
  waits = false;
  recorded = new Recorded();
  writer = 'opening';
  set({ kind: 'getting', model, progress: 0 });

  // Both at once: the microphone here, and Claude's.
  const mic = openMicrophone(mine);
  const listen = (): void => {
    if (mine === run && state.kind === 'getting' && rec) set({ kind: 'listening', since: Date.now(), phrases: phrasesNow() });
  };
  const beluga = async (): Promise<void> => {
    if (reach) client = await reach;
    const api = client!.api;
    const id = claudes ? await (api.voice.claudeStart(claudes) as Promise<{ id: string }>).then((r) => r.id, () => undefined) : undefined;
    // Esc, or stopped already, while Claude opened: its microphone closes.
    if (mine !== run || writer !== 'opening') {
      if (id && mine === run) void api.voice.claudeCancel().catch(() => undefined);
      return;
    }
    if (id) {
      if (!(await mic) || mine !== run || writer !== 'opening') return;
      followClaude(id);
      sayOnce();
      return listen();
    }
    if (claudes) void sayWhyNot(model);
    if (!(await modelReady(model))) return;
    // Loaded while you begin to speak.
    void api.voice.prepare(model).catch(() => undefined);
    if (!(await mic) || mine !== run || writer !== 'opening') return;
    localWrites();
    listen();
  };
  const fail = (error: string): void => {
    if (mine !== run) return;
    cancelDictation();
    set({ kind: 'off', error });
  };
  mic.catch((e: unknown) => {
    const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    fail(denied ? `Beluga can’t use the microphone: allow it in ${microphoneSettings()}` : `Couldn’t start listening: ${errorText(e)}`);
  });
  beluga().catch((e: unknown) => fail(`Couldn’t get ${VOICE_MODELS[model].label}: ${errorText(e)}`));
}

/** Start, after asking who writes it down when that was never picked (and Claude could). */
async function startOrAsk(prefer?: HTMLTextAreaElement | null): Promise<void> {
  const p = getPrefs();
  if (client && inApp() && !only && !p.voicePicked && p.voiceModel === 'suggested') {
    const box = pickTarget(prefer);
    const its = await (client.api.voice.claude() as Promise<{ available: boolean }>).catch(() => ({ available: false }));
    if (state.kind !== 'off') return;
    if (box && its.available) {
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
  if (by !== 'whisper-base') setPrefs({ voiceModel: by, voicePicked: true, ...(by === 'claude' ? { voiceClaudeTold: true } : {}) });
  set({ kind: 'off' });
  void startDictation(el);
}
export const writerName = (by: VoiceWriter): string => (by === 'claude' ? 'Claude' : VOICE_MODELS[by].label);

/** Stop listening; when the last phrases are written down, the words go in (and are sent, when asked or set). */
export async function finishDictation(opts: { send?: boolean } = {}): Promise<void> {
  if (state.kind === 'getting') return cancelDictation();
  if (state.kind === 'writing' && opts.send) return set({ ...state, send: true });
  if (state.kind !== 'listening' || !client) return;
  stopRecording();
  // How long you spoke, and where, for your stats (the Usage tab): only the time, never the words.
  const spokeMs = Math.min(3_600_000, Math.round(Date.now() - state.since));
  const spokeIn = place?.channel;
  if (spokeMs > 0) void client.api.stats.note({ kind: 'dictation', ms: spokeMs, ...(spokeIn ? { channel: spokeIn } : {}) }).catch(() => undefined);
  const mine = run;
  const target = into;
  const last = cutter?.end();
  cutter = undefined;
  if (last) phraseCut(last);
  const send = opts.send ?? getPrefs().voiceSend;
  set({ kind: 'writing', phrases: phrasesNow(), send });
  if (writer !== 'local') {
    const c = claude;
    claude = undefined;
    if (!c || !(await claudeWrites(c.id))) {
      if (mine !== run) return;
      // Nothing from Claude, though you spoke: the recording here, by the computer's own model (it may come first).
      if (held.length) {
        try {
          if (!(await modelReady(voiceModelOf(voicePrefs()))) || mine !== run) return;
        } catch (e) {
          if (mine === run) set({ kind: 'off', error: `Couldn’t write that down: ${errorText(e)}` });
          return;
        }
        set({ kind: 'writing', phrases: [], send });
      }
      localWrites();
      showPhrases();
    }
  }
  await queue;
  const now = getDictation();
  if (mine !== run || now.kind !== 'writing') return;
  const words = joinPhrases(phrases.map((x) => x.text));
  const failed = phrases.some((x) => x.status === 'failed');
  if (!target) return set({ kind: 'off' });
  if (asks) return set(words ? { kind: 'kept', words, waits } : { kind: 'off' });
  if (!words) return set({ kind: 'off', error: failed ? 'Couldn’t write that down. Try again.' : 'Didn’t catch that. Try again a little closer to the microphone.' });
  if (target.take) {
    set({ kind: 'off' });
    return target.take(words);
  }
  const box = home();
  const el = box?.el();
  if (!box || !el) {
    // You're somewhere else: they wait for that chat's box, unsent.
    if (place?.key === undefined) return set({ kind: 'off', error: 'That chat closed before it was written down' });
    const had = waiting.get(place.key);
    waiting.set(place.key, had ? `${had} ${words}` : words);
    return set({ kind: 'off', ended: 'box' });
  }
  const at = placeIn(el);
  const before = el.value.slice(0, at.start);
  const after = el.value.slice(at.end);
  const said = spoken(before, words);
  insertText(el, said, at);
  // All of it is in the box now; its last letters still come in over it.
  const value = before + said + after;
  const landed: Landed | undefined = el.value === value ? { value, caret: before.length + said.length, before, words, after } : undefined;
  const sends = now.send && !failed;
  set({ kind: 'off', ended: sends ? 'sent' : 'box', ...(landed ? { landed } : {}), ...(failed ? { error: 'A part of it couldn’t be written down: read it over.' } : {}) });
  // After React has the words in its state; a part missing never goes unread. A window you can't see draws no frames.
  if (!sends) return;
  if (document.hasFocus()) requestAnimationFrame(() => box.send());
  else setTimeout(() => box.send(), 50);
}

/** Esc: it stops. With something said, its words wait for your answer ('kept'); with nothing, or a second esc, it's gone. */
export function stopDictation(): void {
  const said = phrasesNow().some((p) => p.text) || held.length > 0 || (cutter?.underway.speechMs ?? 0) >= 450;
  if (state.kind !== 'listening' || !said) return cancelDictation();
  asks = true;
  void finishDictation({ send: false });
}

/** Nobody has spoken for minutes. In a box, the words go in (never sent); over another app they'd land wherever you are by then, so it asks. */
function forgotten(): void {
  if (state.kind !== 'listening') return;
  if (!only) return void finishDictation({ send: false });
  waits = true;
  stopDictation();
}

/** Words finished already, asked about as esc does (you stopped what was being made of them). */
export function askAbout(words: string): void {
  if (state.kind === 'off') set({ kind: 'kept', words, waits: false });
}

/** Your answer to the words esc stopped: on the clipboard. (Let go: cancelDictation.) */
export function copyKept(): void {
  if (state.kind !== 'kept') return;
  const { words } = state;
  set({ kind: 'off' });
  void copyText(words).then(
    () => client?.store.dispatch({ type: 'toast', text: 'Copied what you said', level: 'info' }),
    () => set({ kind: 'off', error: 'Couldn’t copy that' }),
  );
}

export function cancelDictation(): void {
  stopRecording();
  // Also one still opening: its microphone never outlives this.
  asks = false;
  if (state.kind !== 'off' && state.kind !== 'kept' && writer !== 'local') void client?.api.voice.claudeCancel().catch(() => undefined);
  run++;
  claude = undefined;
  held = [];
  draft = undefined;
  writer = 'local';
  cutter = undefined;
  phrases = [];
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
export const gettingLine = (s: Extract<DictationState, { kind: 'getting' }>): string =>
  s.progress > 0 ? `Getting ${VOICE_MODELS[s.model].label} on ${thisComputer()} · ${Math.round(s.progress * 100)}% of ${voiceSize(VOICE_MODELS[s.model].files.mac?.bytes ?? 0)}, once` : 'Getting ready…';

/* ---------- The shortcut ---------- */

/** Return and esc are the dictation's in its own chat. On another page, or in another chat's box beside it, they're what they always are there. */
const keysAreIts = (): boolean => homeShows() && ![...targets].some((t) => t.el() && t.el() === document.activeElement && !isHome(t.el()));

/** The shortcut pressed: start (and note when, for push-to-talk), or, listening already, write it in. */
function shortcutDown(): void {
  if (state.kind === 'off') {
    keyDownAt = Date.now();
    void startOrAsk();
  } else if (state.kind === 'listening') {
    keyDownAt = undefined;
    void finishDictation();
  } else if (state.kind === 'getting') cancelDictation();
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
          return stopDictation();
        }
        if (e.key === 'Enter' && state.kind === 'kept' && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          return copyKept();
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
      off = await listen<'down' | 'up'>('voice-pill-key', ({ payload }) => {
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
