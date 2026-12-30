import LiveAudioStream from '@fugood/react-native-audio-pcm-stream';
import { Camera } from 'expo-camera';
import { PermissionsAndroid, Platform } from 'react-native';
import { coerceVoice, computerModel, resolveVoice, TINYASR_LANGUAGES, type VoiceChoice, type VoiceSetting, voiceKnows } from '../../../src/shared/voice-models';
import { unknownLanguage, whyMissed } from '../../../src/shared/voice-missed';
import { fromB64, toB64 } from './b64';
import { floatsOf, SAMPLE_RATE, wavOf } from './dictate';
import { type AudioSource, useVoiceSession, type VoicePlatform, type VoiceSession } from './voice-session';
export type { Phrase, VoiceSession, VoiceView } from './voice-session';
import { kv } from './kv';
import { liveDictation } from './live-dictation';
import { calls } from './link/calls';
import type { TranscriptView } from './link/protocol';
import { store } from './store';
import { warmSpeech, writeSpeech } from './tinyasr/engine';
import { getSpeechModel, speechModelReady } from './tinyasr/files';

/**
 * Speak instead of typing on the phone (the Ask sheet's and a conversation's microphone): each pause
 * cuts a phrase that's written down at once while you keep talking (lib/voice-session.ts). Where is
 * Settings › Voice (src/shared/voice-models.ts: presets, and the one suggested):
 * - **Claude, on your computer** (BLG-1893, suggested): the sound goes to the computer as you speak, Claude Code's own
 *   dictation writes it down there, and the words come back live (lib/live-dictation.ts). When it can't, the
 *   computer's model writes down the same recording.
 * - **TinyASR, on your computer**: each phrase goes there as a WAV (`put`, then companion.transcribe), and is deleted
 *   once it's written down. With the computer away, too old, or still getting its model, the phone writes the rest
 *   down itself and says so.
 * - **TinyASR, on this phone** (lib/tinyasr): the same model and rules. It comes once, the first time it's needed.
 */

export const voiceAvailable = (): boolean => Platform.OS === 'android' || Platform.OS === 'ios';

/* ---------- The setting ---------- */

export const voiceSetting = (): VoiceSetting => coerceVoice(kv.get('voice'));
export const setVoiceSetting = (v: VoiceSetting): void => kv.set('voice', v);
/** What the setting means with this Mac (its version, not whether it's awake now: that's decided when you speak). */
export const voiceChoice = (set: VoiceSetting = voiceSetting()): VoiceChoice => resolveVoice(set, { macVoice: store.supports('voice'), macClaude: store.supports('claudeVoice'), locale: phoneLocale() });
/** The phone's own language: what Claude is told when none is picked. */
export const phoneLocale = (): string => Intl.DateTimeFormat().resolvedOptions().locale;
/** A computer from before TinyASR (1.92). */
export const macWhisper = (): boolean => store.supports('voice') && !store.supports('tinyasr');
const macOpen = (): boolean => store.supports('voice') && store.getState().phase === 'open';

/** The language of the words before, for a phrase too short to tell; else the phone's own. */
let told: string | undefined;
const hint = (): string | undefined => told ?? phoneLocale().toLowerCase().split(/[-_]/)[0];

/** A phrase written down on this phone. It throws, with why, when something was said and can't be written down. */
async function onPhone(pcm: Uint8Array, language: string): Promise<string> {
  if (!voiceKnows('tinyasr', language)) throw new Error(`${unknownLanguage(language)}.`);
  if (!speechModelReady()) await getSpeechModel(() => {});
  const said = await writeSpeech(toB64(pcm), language, hint());
  if (said.missed) throw new Error(`${whyMissed(said)}.`);
  if (said.language && (TINYASR_LANGUAGES as readonly string[]).includes(said.language)) told = said.language;
  return said.text;
}

/** A phrase written down on your Mac (BLG-140): the WAV goes up (`put`), the words come back. */
async function onMac(pcm: Uint8Array, language: string, prompt: string | undefined): Promise<Pick<TranscriptView, 'text' | 'missed'>> {
  const ref = await store.put('voice.wav', 'audio/wav', toB64(wavOf(pcm)));
  const r = await store.call<TranscriptView>(calls.transcribe(ref, computerModel(language, macWhisper()), language, prompt), { queue: false });
  return r ?? { text: '' };
}

async function micAllowed(): Promise<boolean> {
  // Asked before the recording starts: the recorder says nothing when iOS refuses, it only hears silence.
  if (Platform.OS === 'ios') return (await Camera.requestMicrophonePermissionsAsync()).granted;
  if (Platform.OS !== 'android') return true;
  const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, { title: 'Speak to Beluga', message: `Beluga writes down what you say, on this phone or on ${store.words().your}, as you chose in Settings › Voice.`, buttonPositive: 'Allow' });
  return r === PermissionsAndroid.RESULTS.GRANTED;
}

/**
 * The native recorder lets go of its AudioRecord on its own thread a read after stop (a buffer,
 * ~64 ms) and then nulls it: started again before that, the old thread releases the new recorder
 * and the app dies on a null one. So a new start waits for the last stop to settle.
 */
const SETTLE_MS = 300;
let settled: Promise<void> = Promise.resolve();

/** The microphone: 16 kHz 16-bit mono from the native recorder, as floats. */
function micSource(): AudioSource {
  let on = false;
  return {
    async start(push) {
      await settled;
      // Rejects when Android won't give the microphone (another app has it): an error, not silence.
      await LiveAudioStream.init({ sampleRate: SAMPLE_RATE, channels: 1, bitsPerSample: 16, audioSource: 6, bufferSize: 2048, wavFile: '' });
      LiveAudioStream.on('data', (b64: string) => on && push(floatsOf(fromB64(b64))));
      on = true;
      LiveAudioStream.start();
    },
    stop() {
      if (!on) return;
      on = false;
      LiveAudioStream.stop();
      settled = new Promise((r) => setTimeout(r, SETTLE_MS));
    },
  };
}

/** Why the Mac didn't write this time speaking (asked once, then the phone carries on). */
let macTrouble: string | undefined;

/** The first time Claude writes it down, say where what you say goes, and how to keep it at home. */
function sayOnce(): void {
  if (kv.get('voiceClaudeTold')) return;
  kv.set('voiceClaudeTold', true);
  store.toast({ text: `Claude writes down what you say now, so the sound goes to Anthropic. To keep it on ${store.words().your}, pick another one in Settings › Voice.`, tone: 'info' });
}

const nativePlatform: VoicePlatform = {
  live(language, on) {
    if (!macOpen()) return undefined;
    const ask = async <T,>(c: Parameters<typeof store.call>[0]): Promise<T> => (await store.call<T>(c, { queue: false }))!;
    return liveDictation(
      {
        start: () => ask(calls.dictateStart(language)),
        hear: (id, b64) => ask(calls.dictateHear(id, b64)),
        stop: (id) => ask(calls.dictateStop(id)),
        cancel: (id) => ask(calls.dictateCancel(id)),
      },
      { words: (text) => (sayOnce(), on.words(text)), failed: on.failed },
    );
  },
  // Left to Beluga, the name beside the time says who writes; picked, you hear that it isn't Claude.
  claudeCant: () => (voiceSetting().preset === 'claude' ? 'Claude couldn’t listen' : undefined),
  choice: () => voiceChoice(),
  begin: () => {
    macTrouble = undefined;
    told = undefined;
  },
  async prepare(choice, onProgress) {
    // Nobody can write it down now: said before you speak, not after. (Claude, or an older computer's Whisper, may know it.)
    const computerKnows = choice.where === 'mac' && macOpen() && (Boolean(choice.claude) || macWhisper());
    if (!computerKnows && !voiceKnows(choice.model, choice.language)) throw new Error(`The voice model can’t do that: ${unknownLanguage(choice.language)}.`);
    // The phone's model before you speak, so each phrase is written the moment it's cut.
    if (choice.where === 'phone' && !speechModelReady()) {
      onProgress(choice.model, 0);
      await getSpeechModel((p) => onProgress(choice.model, p));
    }
    if (choice.where === 'phone') void warmSpeech(choice.language).catch(() => {});
    return true;
  },
  allowed: micAllowed,
  source: micSource,
  async write(pcm, choice, prompt) {
    if (choice.where === 'mac' && !macTrouble) {
      if (!macOpen()) macTrouble = store.supports('voice') ? `${store.words().Your} is away` : `${store.words().Your} needs an update to write it down`;
      else {
        const r = await onMac(pcm, choice.language, prompt).catch((e: unknown) => {
          macTrouble = e instanceof Error ? e.message.replace(/\.$/, '') : `${store.words().Your} couldn’t`;
          return undefined;
        });
        // The same model is here: it would miss it too.
        if (r?.missed) throw new Error(`${r.missed.why}.`);
        if (r) return { text: r.text };
      }
    }
    return { text: await onPhone(pcm, choice.language), ...(choice.where === 'mac' ? { note: `${macTrouble}: written on this phone instead.` } : {}) };
  },
};

/** The microphone: start listening (getting the phone's model first if it's needed and not here); stop to edit, or to send it as said. */
export function useVoice(on: { readonly text: (words: string) => void; readonly send: (words: string) => void }): VoiceSession {
  return useVoiceSession(nativePlatform, on);
}
