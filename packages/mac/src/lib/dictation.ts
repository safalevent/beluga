import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { TranscriptView, VoiceMacView } from '@beluga/companion/protocol.js';
import { claudeVoiceLanguage, triesClaude } from '@beluga/shared/claude-voice.js';
import { suggestVoice, VOICE_MODELS, type VoiceModelId, voiceKnows, voiceSize } from '@beluga/shared/voice-models.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { insertText } from '../chat/paste-paths.js';
import { inApp } from './boot.js';
import { getPrefs, setPrefs, usePrefs, type UiPrefs } from './prefs.js';
import { joinPhrases, PhraseCutter, PHRASE_RATE, promptFrom, Resampler } from '@beluga/shared/voice-phrases.js';
import { accelLabel, cleanWords, DICTATION_MAX_SECONDS, dictationAudio, HOLD_MS, matchesAccel, parseAccel, spoken, wavFromFloats } from './dictation-model.js';
import { isRecording } from './shortcuts.js';
import { microphoneSettings, thisComputer } from './os-words.js';

/**
 * Speak instead of typing (BLG-145): the microphone beside Send, and the talk shortcut (Settings ›
 * Voice). The window records (getUserMedia, from the microphone picked there), and each pause cuts a phrase (BLG-160) that the daemon
 * writes down on the Mac's GPU at once (voice.transcribe: Whisper Turbo or Parakeet, the phone's On
 * your Mac engine), in order, while you keep talking; so when you stop, the words are ready. They go
 * in at the cursor of the box you were in, to read over; or, with Send right away, they're sent.
 *
 * Signed in to Claude, Claude Code's own dictation writes it down instead (src/agent/claude-voice.ts).
 * It opens the microphone itself, so one Claude is kept open and ready for you: it
 * listens a tenth of a second after the click, and "listening" shows only once it does. The window
 * records too: when Claude can't, or hears nothing, the computer's own model writes down all of it.
 *
 * The shortcut: hold it and talk, let go to write it in; or tap it, talk, then ↩ (or the shortcut
 * again). ⌘↩ writes it in and sends it whatever the setting; esc throws it away. "From any app"
 * registers it with macOS, so it brings Beluga forward and listens from wherever you are.
 */

/** A phrase cut at a pause: being written down, written, or not (it failed). */
export interface Phrase {
  readonly id: number;
  readonly status: 'writing' | 'done' | 'failed';
  readonly text?: string;
  /** The words so far, still changing (Claude's). */
  readonly live?: boolean;
}

export type DictationState =
  | { readonly kind: 'off'; readonly error?: string }
  | { readonly kind: 'getting'; readonly model: VoiceModelId; readonly progress: number }
  | { readonly kind: 'listening'; readonly since: number; readonly phrases: readonly Phrase[] }
  /** Stopped: the last phrases are being written down (then they go in, or are sent). */
  | { readonly kind: 'writing'; readonly phrases: readonly Phrase[]; readonly send: boolean };

let state: DictationState = { kind: 'off' };
const subs = new Set<() => void>();
const set = (next: DictationState): void => {
  state = next;
  for (const f of [...subs]) f();
};
export const getDictation = (): DictationState => state;
export function useDictation(): DictationState {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    getDictation,
  );
}

/* ---------- Where the words go: the boxes that take them ---------- */

interface Target {
  readonly el: () => HTMLTextAreaElement | null;
  /** Takes the words itself, not into a box (the pill over other apps). */
  readonly take?: (words: string) => void;
  readonly send: () => void;
  /** The conversation (or project page) it writes into, for your stats. */
  readonly channel: () => string | undefined;
}
const targets = new Set<Target>();
let lastTarget: Target | undefined;
/** The box the words go to while one is being written down. */
let into: Target | undefined;
export const dictatingInto = (el: HTMLTextAreaElement | null): boolean => state.kind !== 'off' && Boolean(el) && into?.el() === el;
/** What went wrong shows under the box it was meant for (or the first on screen, when there was none). */
export const errorIn = (el: HTMLTextAreaElement | null): string | undefined =>
  state.kind === 'off' && state.error && el && (into?.el()?.isConnected ? into.el() === el : pickTarget()?.el() === el) ? state.error : undefined;

/** A composer takes dictated words (and Send right away sends them with its own send). */
export function useDictationTarget(ref: React.RefObject<HTMLTextAreaElement | null>, send: () => void, channel?: string): void {
  const sendRef = useRef(send);
  sendRef.current = send;
  const channelRef = useRef(channel);
  channelRef.current = channel;
  useEffect(() => {
    const t: Target = { el: () => ref.current, send: () => sendRef.current(), channel: () => channelRef.current };
    targets.add(t);
    const focused = (): void => void (lastTarget = t);
    const el = ref.current;
    el?.addEventListener('focus', focused);
    if (el && document.activeElement === el) lastTarget = t;
    return () => {
      el?.removeEventListener('focus', focused);
      targets.delete(t);
      if (lastTarget === t) lastTarget = undefined;
    };
  }, [ref]);
}

let only: Target | undefined;
/** This window has no boxes: every word goes to `take` (the pill over other apps, src/voicepill). */
export function dictateTo(take: (words: string) => void): void {
  only = { el: () => null, send: () => undefined, channel: () => undefined, take };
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

let client: SocketClient | undefined;
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The model's here, or comes now (the bar shows how far; esc stops waiting): → it's ready. */
async function modelReady(model: VoiceModelId): Promise<boolean> {
  const api = client!.api;
  let v = (await api.voice.models()) as VoiceMacView;
  const here = (x: VoiceMacView) => x.models.find((m) => m.model === model);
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

/* ---------- Recording, cut into phrases ---------- */

interface Recording {
  readonly stream: MediaStream;
  readonly ctx: AudioContext;
  readonly node: ScriptProcessorNode;
  readonly timer: ReturnType<typeof setTimeout>;
}
let rec: Recording | undefined;
/** The recording at 16 kHz (two minutes and a little), and how much of it there is. */
let samples = new Float32Array(0);
let heard = 0;
let cutter: PhraseCutter | undefined;
/** Phrases are written down one after another; `run` counts recordings, so a cancelled one's answers are dropped. */
let queue: Promise<void> = Promise.resolve();
let run = 0;
let phrases: Phrase[] = [];
/** The shortcut went down at (push-to-talk if it's held past HOLD_MS). */
let keyDownAt: number | undefined;

/** Who writes this one down: not known yet (Claude is opening), Claude, or the computer's own model. */
let writer: 'opening' | 'claude' | 'local' = 'local';
/** The phrases cut while it isn't the computer's own model: for when it has to after all. */
let held: Array<{ readonly from: number; readonly to: number }> = [];
/** Claude listening now: its id, and asking for its words. */
let claude: { readonly id: string; readonly ask: () => void } | undefined;

const WORDS_EVERY_MS = 250;
const KEEP_READY_MS = 4 * 60_000;

const phrasesNow = (): readonly Phrase[] => phrases;
function showPhrases(): void {
  if (state.kind === 'listening') set({ ...state, phrases: phrasesNow() });
  else if (state.kind === 'writing') set({ ...state, phrases: phrasesNow() });
}

function stopRecording(): void {
  const r = rec;
  rec = undefined;
  if (!r) return;
  clearTimeout(r.timer);
  r.node.onaudioprocess = null;
  r.node.disconnect();
  for (const t of r.stream.getTracks()) t.stop();
  void r.ctx.close().catch(() => undefined);
}

/** A part of the recording, by the computer's own model. */
async function transcribePart(from: number, to: number, prompt?: string): Promise<string> {
  const p = getPrefs();
  const wav = wavFromFloats(samples.slice(from, to));
  let bin = '';
  for (let i = 0; i < wav.length; i += 0x8000) bin += String.fromCharCode(...wav.subarray(i, i + 0x8000));
  const r = (await client!.api.voice.transcribe(btoa(bin), { model: voiceModelOf(p), language: p.voiceLanguage, ...(prompt ? { prompt } : {}) })) as TranscriptView;
  return cleanWords(r.text);
}

/** A phrase cut out: written down after the ones before it (with their words as Whisper's prompt). */
function writeDown(from: number, to: number): void {
  const mine = run;
  const id = phrases.length;
  phrases = [...phrases, { id, status: 'writing' }];
  showPhrases();
  queue = queue.then(async () => {
    if (mine !== run || !client) return;
    const text = await transcribePart(from, to, promptFrom(joinPhrases(phrases.map((x) => x.text)))).catch(() => undefined);
    if (mine !== run) return;
    phrases = phrases.map((x) => (x.id === id ? { id, status: text === undefined ? 'failed' : 'done', ...(text ? { text } : {}) } : x));
    showPhrases();
  });
}

/** A phrase cut at a pause: written down now, or kept while Claude writes. */
function phraseCut(cut: { readonly start: number; readonly end: number; readonly speechMs: number }): void {
  // A phrase of noise (a click, a cough) isn't worth writing down.
  if (cut.speechMs < 200) return;
  if (writer === 'local') writeDown(cut.start, cut.end);
  else held.push({ from: cut.start, to: cut.end });
}

/** The computer's own model from here on, with everything said so far. */
function localWrites(): void {
  writer = 'local';
  claude = undefined;
  phrases = [];
  const kept = held;
  held = [];
  for (const h of kept) writeDown(h.from, h.to);
}

/* ---------- Claude's own dictation ---------- */

type ClaudeLanguage = Parameters<SocketClient['api']['voice']['claudeStart']>[0];
/** The language Claude is told, when it's Claude that should write it down. */
function claudeLanguage(): ClaudeLanguage | undefined {
  const p = getPrefs();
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
        // It stopped by itself (a minute of silence): what it has goes in. With nothing heard, go on:
        // the recording here is written down at the end.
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
  c.onFrame = (level, speaking) => {
    wave.push({ level, speaking, at: performance.now() });
    if (wave.length > WAVE_KEEP) wave = wave.slice(-WAVE_KEEP);
  };
  node.onaudioprocess = (e) => {
    const at16 = resample.push(e.inputBuffer.getChannelData(0));
    const room = Math.min(at16.length, samples.length - heard);
    samples.set(at16.subarray(0, room), heard);
    heard += room;
    for (const cut of c.push(at16.subarray(0, room))) phraseCut(cut);
    claude?.ask();
  };
  source.connect(node);
  node.connect(ctx.destination);
  rec = { stream, ctx, node, timer: setTimeout(() => void finishDictation(), DICTATION_MAX_SECONDS * 1000) };
  return true;
}

/** Start listening, into the box you're in (or `prefer`). `reach`: Beluga, when it's still connecting. */
export async function startDictation(prefer?: HTMLTextAreaElement | null, reach?: Promise<SocketClient>): Promise<void> {
  if (state.kind !== 'off' || (!client && !reach)) return;
  into = pickTarget(prefer);
  if (!into) return set({ kind: 'off', error: 'Open a chat to speak into' });
  const mine = ++run;
  const model = voiceModelOf(getPrefs());
  const language = claudeLanguage();
  queue = Promise.resolve();
  phrases = [];
  held = [];
  wave = [];
  claude = undefined;
  heard = 0;
  samples = new Float32Array(PHRASE_RATE * (DICTATION_MAX_SECONDS + 2));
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
    const id = language ? await (api.voice.claudeStart(language) as Promise<{ id: string }>).then((r) => r.id, () => undefined) : undefined;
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
    if (!(await modelReady(model))) return;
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

/** Stop listening; when the last phrases are written down, the words go in (and are sent, when asked or set). */
export async function finishDictation(opts: { send?: boolean } = {}): Promise<void> {
  if (state.kind === 'getting') return cancelDictation();
  if (state.kind === 'writing' && opts.send) return set({ ...state, send: true });
  if (state.kind !== 'listening' || !client) return;
  stopRecording();
  // How long you spoke, and where, for your stats (the Usage tab): only the time, never the words.
  const spokeMs = Math.min(3_600_000, Math.round(Date.now() - state.since));
  const spokeIn = into?.channel();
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
          if (!(await modelReady(voiceModelOf(getPrefs()))) || mine !== run) return;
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
  if (!words) return set({ kind: 'off', error: failed ? 'Couldn’t write that down. Try again.' : 'Didn’t catch that. Try again a little closer to the microphone.' });
  if (target.take) {
    set({ kind: 'off' });
    return target.take(words);
  }
  const el = target.el();
  if (!el?.isConnected) return set({ kind: 'off', error: 'That chat closed before it was written down' });
  insertText(el, spoken(el.value.slice(0, el.selectionStart ?? el.value.length), words));
  set(failed ? { kind: 'off', error: 'A part of it couldn’t be written down: read it over.' } : { kind: 'off' });
  // After React has the words in its state; a part missing never goes unread.
  if (now.send && !failed) requestAnimationFrame(() => target.send());
}

export function cancelDictation(): void {
  stopRecording();
  // Also one still opening: its microphone never outlives this.
  if (state.kind !== 'off' && writer !== 'local') void client?.api.voice.claudeCancel().catch(() => undefined);
  run++;
  claude = undefined;
  held = [];
  writer = 'local';
  cutter = undefined;
  phrases = [];
  keyDownAt = undefined;
  set({ kind: 'off' });
}

/** The mic button: start, or write it in. */
export function toggleDictation(prefer?: HTMLTextAreaElement | null): void {
  if (state.kind === 'off') void startDictation(prefer);
  else if (state.kind === 'listening') void finishDictation();
  else if (state.kind === 'getting') cancelDictation();
}

export const clearDictationError = (): void => {
  if (state.kind === 'off' && state.error) set({ kind: 'off' });
};

/** The bar's words for the model coming. */
export const gettingLine = (s: Extract<DictationState, { kind: 'getting' }>): string =>
  s.progress > 0 ? `Getting ${VOICE_MODELS[s.model].label} on ${thisComputer()} · ${Math.round(s.progress * 100)}% of ${voiceSize(VOICE_MODELS[s.model].files.mac?.bytes ?? 0)}, once` : 'Getting ready…';

/* ---------- The shortcut ---------- */

/** The shortcut pressed: start (and note when, for push-to-talk), or, listening already, write it in. */
function shortcutDown(): void {
  if (state.kind === 'off') {
    keyDownAt = Date.now();
    void startDictation();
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

const shortcutTaken = (shortcut: string, e: unknown): void => client?.store.dispatch({ type: 'toast', text: `The talk shortcut ${accelLabel(shortcut)} couldn’t be set for every app (another app may use it): ${errorText(e)}`, level: 'warn' });

/** Mounted once (App): the API, the in-window shortcut, ↩ and esc while listening, and From any app. */
export function useDictationSetup(c: SocketClient): void {
  client = c;
  const prefs = usePrefs();
  const accel = prefs.voiceShortcut ? parseAccel(prefs.voiceShortcut) : undefined;
  const global = prefs.voiceAnyApp && inApp() && Boolean(accel);
  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      // Settings › Keyboard is recording a shortcut: the keys are its.
      if (isRecording()) return;
      if (state.kind !== 'off') {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          return cancelDictation();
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
    void import('@tauri-apps/plugin-global-shortcut')
      .then(async ({ register, unregister }) => {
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
        if (!alive) await unregister(shortcut);
      })
      .catch((e: unknown) => shortcutTaken(shortcut, e));
    return () => {
      alive = false;
      if (registered) void import('@tauri-apps/plugin-global-shortcut').then(({ unregister }) => unregister(shortcut)).catch(() => undefined);
    };
  }, [global, prefs.voicePill, prefs.voiceShortcut]);

  // From any app, where you're typing: the pill (src/voicepill). In this window it's the box, as ever.
  useEffect(() => {
    if (!inApp()) return;
    const shortcut = global && prefs.voicePill ? prefs.voiceShortcut : null;
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke('set_voice_pill', { shortcut })).catch((e: unknown) => shortcut && shortcutTaken(shortcut, e));
    if (!shortcut) return;
    let off: (() => void) | undefined;
    let gone = false;
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      off = await listen<'down' | 'up'>('voice-pill-key', ({ payload }) => {
        if (isRecording()) return;
        if (payload === 'down') shortcutDown();
        else shortcutUp();
      });
      if (gone) off();
    });
    return () => {
      gone = true;
      off?.();
    };
  }, [global, prefs.voicePill, prefs.voiceShortcut]);

  // One Claude stays ready while you use it to speak (it holds about 180 MB): said again now and then,
  // so it goes by itself once Beluga's window has.
  const ready = inApp() && (prefs.voiceClaudeTold || global);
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
