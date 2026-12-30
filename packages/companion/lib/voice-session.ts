import { useEffect, useRef, useState } from 'react';
import { type SharedValue, useSharedValue } from 'react-native-reanimated';
import { type VoiceChoice, VOICE_MODELS, type VoiceModelId, type VoiceWhere } from '../../../src/shared/voice-models';
import { FORGOTTEN_MS, joinPhrases, PhraseCutter, promptFrom, Recorded } from '../../../src/shared/voice-phrases';
import { cleanTranscript, pcm16 } from './dictate';
import type { LiveDictation } from './live-dictation';

/**
 * One time speaking into the phone (BLG-160, BLG-161), the same on the phone and in the web build:
 * the recording is cut at your pauses (src/shared/voice-phrases.ts) and each phrase is written down
 * at once, in order, while you keep talking (on your Mac, or on the phone: the platform's `write`),
 * with the words before as the prompt an older computer's Whisper takes. When you stop, the last phrase is written and the
 * words go into the box to edit (■), or are sent as you said them (↑).
 *
 * The microphone opens at the tap, while the model gets ready (or comes, the first time): what's said
 * meanwhile is cut and kept, and written down once it's there. The first words are never lost.
 *
 * Claude on your computer writes first when it's chosen (`live`, BLG-1893): it hears the sound as it comes and its
 * words replace each other as they firm up. The phrases are cut all the same, and kept: if Claude can't, or
 * stops, or heard nothing, they're all written down the other way. Nothing said is lost.
 *
 * The platforms (lib/voice.ts, lib/voice.web.ts) give the microphone and the writing down; this
 * keeps the phrases, the queue and what the screen shows. Your voice's level is a shared value, so
 * the animation follows it on the UI thread without re-rendering.
 */

export interface Phrase {
  readonly id: number;
  readonly status: 'writing' | 'done' | 'failed';
  readonly text?: string;
  /** Claude's words so far, still changing. */
  readonly live?: boolean;
}

export type VoiceView =
  | { readonly phase: 'off'; readonly error?: string; readonly note?: string }
  | { readonly phase: 'getting'; readonly model: VoiceModelId; readonly progress: number; /** You spoke already: the words are kept, and written down once it's here. */ readonly kept?: boolean }
  | { readonly phase: 'listening'; readonly since: number; readonly phrases: readonly Phrase[]; readonly where: VoiceWhere; /** Who writes it down, by name. */ readonly by: string; readonly note?: string; /** The model is still coming: the words wait for it. */ readonly getting?: { readonly model: VoiceModelId; readonly progress: number } }
  /** Stopped: the last phrases are being written down; then they go in (`send`: or are sent). */
  | { readonly phase: 'writing'; readonly phrases: readonly Phrase[]; readonly where: VoiceWhere; readonly by: string; readonly send: boolean; readonly note?: string };

/** The microphone: 16 kHz floats as they come. */
export interface AudioSource {
  start(push: (samples: Float32Array) => void): Promise<void>;
  stop(): void;
}

export interface VoicePlatform {
  /** What the setting means now (where, which model, which language). */
  choice(): VoiceChoice;
  /** While it listens already: the phone's model here (it may come now, `onProgress`) → false: don't listen. */
  prepare(choice: VoiceChoice, onProgress: (model: VoiceModelId, progress: number) => void): Promise<boolean>;
  /** The microphone may be used (asks the first time). */
  allowed(): Promise<boolean>;
  source(): AudioSource;
  /** One phrase (16-bit PCM) → its words, and a note when it was written somewhere else than chosen (the Mac away). */
  write(pcm: Uint8Array, choice: VoiceChoice, prompt: string | undefined): Promise<{ text: string; note?: string }>;
  /** Claude on your computer hears it as it comes; undefined: it can't be reached. */
  live?(language: NonNullable<VoiceChoice['claude']>, on: { readonly words: (text: string) => void; readonly failed: (e: unknown) => void }): LiveDictation | undefined;
  /** Said when Claude couldn't and the model writes instead (undefined: nothing to say). */
  claudeCant?(): string | undefined;
  /** A new time speaking: forget the last one's trouble (the Mac being away is asked again). */
  begin(): void;
}

const NOTHING_HEARD = 'Didn’t catch that. Try again a little closer.';
/** Who writes it down, as the line under the words says it. */
const modelName = (c: VoiceChoice): string => `${VOICE_MODELS[c.model].label} ${c.where === 'mac' ? 'on your computer' : 'on this phone'}`;
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface VoiceSession {
  readonly view: VoiceView;
  /** Your voice now, 0–1, and 1 while it's speech (for the animation, on the UI thread). */
  readonly level: SharedValue<number>;
  readonly speaking: SharedValue<number>;
  start(): Promise<void>;
  /** Stop: the words go into the box ('edit'), or are sent once written down ('send'). */
  finish(how: 'edit' | 'send'): void;
  cancel(): void;
}

export function useVoiceSession(platform: VoicePlatform, on: { readonly text: (words: string) => void; readonly send: (words: string) => void }): VoiceSession {
  const [view, setView] = useState<VoiceView>({ phase: 'off' });
  const level = useSharedValue(0);
  const speaking = useSharedValue(0);
  const handlers = useRef(on);
  handlers.current = on;
  const s = useRef({
    run: 0,
    source: undefined as AudioSource | undefined,
    cutter: undefined as PhraseCutter | undefined,
    recorded: new Recorded(),
    phrases: [] as Phrase[],
    queue: Promise.resolve() as Promise<void>,
    choice: undefined as VoiceChoice | undefined,
    /** Claude, hearing it now. */
    live: undefined as LiveDictation | undefined,
    /** The phrases cut while Claude writes, in case it can't. */
    held: [] as Uint8Array[],
    note: undefined as string | undefined,
    /** The model can write down now. */
    ready: false,
    /** The microphone is opening (or the phone asks you about it): a second tap doesn't open another. */
    starting: false,
    /** Stopped before it could: sent once written down, or put in the box. */
    send: false,
    getting: undefined as { readonly model: VoiceModelId; readonly progress: number } | undefined,
    view: { phase: 'off' } as VoiceView,
  }).current;
  const show = (v: VoiceView): void => {
    s.view = v;
    setView(v);
  };
  const refresh = (): void => {
    const v = s.view;
    if (v.phase === 'listening' || v.phase === 'writing') show({ ...v, phrases: s.phrases, by: by(), ...(s.note ? { note: s.note } : {}) });
  };
  const by = (): string => (s.live ? 'Claude' : modelName(s.choice!));
  const dropLive = (): void => {
    const live = s.live;
    s.live = undefined;
    s.held = [];
    live?.cancel();
  };

  const stopSource = (): void => {
    s.source?.stop();
    s.source = undefined;
    level.value = 0;
    speaking.value = 0;
  };

  /** A phrase cut out: written down after the ones before it. */
  const cutOut = (from: number, to: number): void => {
    const pcm = pcm16(s.recorded.slice(from, to));
    s.recorded.forget(to);
    if (s.live) s.held.push(pcm);
    else writeDown(pcm);
  };
  /** Claude can't: what was said until now is written down by the model, and so is what comes. */
  const withoutClaude = (): void => {
    const held = s.held;
    s.live = undefined;
    s.held = [];
    s.phrases = [];
    const why = platform.claudeCant?.();
    if (why) s.note = `${why}: ${modelName(s.choice!)} writes it instead.`;
    refresh();
    for (const pcm of held) writeDown(pcm);
  };
  const writeDown = (pcm: Uint8Array): void => {
    const mine = s.run;
    const id = s.phrases.length;
    s.phrases = [...s.phrases, { id, status: 'writing' }];
    refresh();
    const choice = s.choice!;
    s.queue = s.queue.then(async () => {
      if (mine !== s.run) return;
      let text: string | undefined;
      try {
        const r = await platform.write(pcm, choice, promptFrom(joinPhrases(s.phrases.map((p) => p.text))));
        text = cleanTranscript(r.text);
        if (r.note) s.note = r.note;
      } catch (e) {
        text = undefined;
        s.note = errorText(e);
      }
      if (mine !== s.run) return;
      s.phrases = s.phrases.map((p) => (p.id === id ? { id, status: text === undefined ? 'failed' : 'done', ...(text ? { text } : {}) } : p));
      refresh();
    });
  };

  /** It can't go on: let go of the microphone, forget this time, say why. */
  const fail = (e?: unknown): void => {
    s.run++;
    stopSource();
    dropLive();
    s.cutter = undefined;
    s.phrases = [];
    if (e === undefined) return show({ phase: 'off' });
    const said = errorText(e);
    show({ phase: 'off', error: /^(The voice model|Your (Mac|PC|Linux|computer)|Beluga needs|Didn’t catch)/.test(said) ? said : 'Couldn’t start listening. Check your connection and try again.' });
  };

  /** The model, while you speak already. Phrases queue behind it. */
  const getReady = async (mine: number, choice: VoiceChoice): Promise<void> => {
    try {
      const ok = await platform.prepare(choice, (model, progress) => {
        if (mine !== s.run) return;
        s.getting = { model, progress };
        if (s.view.phase === 'listening') show({ ...s.view, getting: s.getting });
        else if (s.view.phase === 'getting') show({ ...s.view, model, progress });
      });
      if (mine !== s.run) return;
      if (!ok) return fail();
    } catch (e) {
      if (mine === s.run) fail(e);
      return;
    }
    s.ready = true;
    s.getting = undefined;
    const v = s.view;
    if (v.phase === 'listening' && v.getting) {
      const { getting: _, ...rest } = v;
      show(rest);
    } else if (v.phase === 'getting') show({ phase: 'writing', phrases: s.phrases, where: choice.where, by: by(), send: s.send });
  };

  const start = async (): Promise<void> => {
    if (s.view.phase !== 'off' || s.starting) return;
    const mine = ++s.run;
    s.starting = true;
    platform.begin();
    s.note = undefined;
    s.ready = false;
    s.send = false;
    s.getting = undefined;
    s.phrases = [];
    s.recorded = new Recorded();
    dropLive();
    const choice = (s.choice = platform.choice());
    let source: AudioSource | undefined;
    try {
      if (!(await platform.allowed())) throw new Error('Beluga needs the microphone to hear you (Settings › Apps › Beluga).');
      if (mine !== s.run) return;
      s.queue = getReady(mine, choice);
      if (choice.claude) {
        s.live = platform.live?.(choice.claude, {
          words: (text) => {
            if (mine !== s.run || !s.live) return;
            s.phrases = [{ id: 0, status: 'done', text: cleanTranscript(text), live: true }];
            refresh();
          },
          failed: () => mine === s.run && s.live && withoutClaude(),
        });
      }
      const cutter = (s.cutter = new PhraseCutter());
      let spokeAt = Date.now();
      cutter.onFrame = (l, sp) => {
        level.value = l;
        speaking.value = sp ? 1 : 0;
        if (sp) spokeAt = Date.now();
      };
      source = s.source = platform.source();
      await source.start((chunk) => {
        if (mine !== s.run) return;
        s.recorded.push(chunk);
        s.live?.push(pcm16(chunk));
        // A phrase of noise (a click, a cough) isn't worth writing down.
        for (const cut of cutter.push(chunk)) if (cut.speechMs >= 200) cutOut(cut.start, cut.end);
        // Forgotten: what was said goes into the box.
        if (Date.now() - spokeAt > FORGOTTEN_MS) finish('edit');
      });
      // Cancelled (or the screen left, or no model) while the microphone was starting: let go of it.
      if (mine !== s.run) return source.stop();
      show({ phase: 'listening', since: Date.now(), phrases: s.phrases, where: choice.where, by: by(), ...(s.note ? { note: s.note } : {}), ...(s.getting ? { getting: s.getting } : {}) });
    } catch (e) {
      source?.stop();
      if (mine === s.run) fail(e);
    } finally {
      s.starting = false;
    }
  };

  /** Stopped: Claude's words, all of them. It heard nothing, or can't: the model writes down what was kept. */
  const lastOfClaude = async (mine: number): Promise<void> => {
    const live = s.live;
    if (!live) return;
    const text = cleanTranscript(await live.stop().catch(() => ''));
    if (mine !== s.run) return;
    if (!text) return withoutClaude();
    s.live = undefined;
    s.held = [];
    s.phrases = [{ id: 0, status: 'done', text, live: true }];
  };

  const finish = (how: 'edit' | 'send'): void => {
    const v = s.view;
    if (v.phase === 'getting') {
      // Send, while the words wait for the model: they're sent once written down.
      if (how === 'send' && v.kept) s.send = true;
      else cancel();
      return;
    }
    if (v.phase === 'writing') {
      if (how === 'send' && !v.send) show({ ...v, send: true });
      return;
    }
    if (v.phase !== 'listening') return;
    const mine = s.run;
    stopSource();
    const last = s.cutter?.end();
    s.cutter = undefined;
    if (last && last.speechMs >= 200) cutOut(last.start, last.end);
    // Nothing was said: no waiting for a model to say so.
    if (!s.phrases.length && !s.held.length) return fail(new Error(NOTHING_HEARD));
    s.send = how === 'send';
    if (!s.ready && s.getting) show({ phase: 'getting', ...s.getting, kept: true });
    else show({ phase: 'writing', phrases: s.phrases, where: v.where, by: by(), send: s.send, ...(s.note ? { note: s.note } : {}) });
    void lastOfClaude(mine).then(() => s.queue).then(() => {
      const now = s.view;
      if (mine !== s.run || now.phase !== 'writing') return;
      const words = joinPhrases(s.phrases.map((p) => p.text));
      const failed = s.phrases.some((p) => p.status === 'failed');
      const note = s.note;
      if (!words) return show({ phase: 'off', error: failed ? (note ?? 'Couldn’t write that down. Try again.') : NOTHING_HEARD });
      show({ phase: 'off', ...(failed ? { error: 'A part of it couldn’t be written down: read it over.' } : note ? { note } : {}) });
      // A part missing never goes unread: it waits in the box.
      if (now.send && !failed) handlers.current.send(words);
      else handlers.current.text(words);
    });
  };

  const cancel = (): void => {
    s.run++;
    stopSource();
    dropLive();
    s.cutter = undefined;
    s.phrases = [];
    show({ phase: 'off' });
  };

  // Leaving the screen stops the microphone.
  useEffect(
    () => () => {
      s.run++;
      stopSource();
      dropLive();
    },
    [],
  );

  return { view, level, speaking, start, finish, cancel };
}

/** The words so far, for the screen. */
export const wordsOf = (phrases: readonly Phrase[]): string => joinPhrases(phrases.map((p) => p.text));
