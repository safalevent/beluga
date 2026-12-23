import type { Underway } from '@beluga/shared/voice-phrases.js';
import { VOICE_MODELS, type VoiceModelId, voiceKnows } from '@beluga/shared/voice-models.js';

/**
 * The words of the phrase you're still saying, on the computer's own model: it's written down again
 * and again as it grows (a draft), and once more in full when a pause ends it. One draft at a time,
 * and only when there's new speech in it. No DOM, no state of the window: dictation.ts feeds it.
 */

/** Less speech than this isn't a word yet (the models guess at it). */
const MIN_SPEECH_MS = 450;
/** Between two drafts: this long, or half of what the last one took, so a slow computer isn't kept busy. */
const MIN_GAP_MS = 200;
/** Never longer than this, though: the first one also waits for the model to load. */
const MAX_GAP_MS = 1_000;

export class PhraseDraft {
  text = '';
  private busy = false;
  /** One failed: no more for this phrase (each would say so on screen). */
  private failed = false;
  private notBefore = 0;
  /** The speech in the last draft. */
  private had = 0;
  /** Counts phrases: a draft of one that has ended is dropped. */
  private phrase = 0;

  constructor(
    private readonly write: (from: number, to: number) => Promise<string>,
    private readonly changed: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The recording grew. */
  heard(u: Underway): void {
    if (this.busy || this.failed || u.speechMs < MIN_SPEECH_MS || u.speechMs === this.had || this.now() < this.notBefore) return;
    const mine = this.phrase;
    const began = this.now();
    this.busy = true;
    this.had = u.speechMs;
    const rest = (): void => {
      this.busy = false;
      this.notBefore = this.now() + Math.max(MIN_GAP_MS, Math.min(MAX_GAP_MS, (this.now() - began) / 2));
    };
    void this.write(u.start, u.end).then(
      (text) => {
        rest();
        if (mine !== this.phrase || !text || text === this.text) return;
        this.text = text;
        this.changed();
      },
      () => {
        rest();
        if (mine === this.phrase) this.failed = true;
      },
    );
  }

  /** The phrase ended → its last draft, to show until it's written down in full. */
  end(): string {
    const text = this.text;
    this.text = '';
    this.had = 0;
    this.failed = false;
    this.phrase++;
    return text;
  }
}

/**
 * Who writes the drafts, and in which language. Parakeet, when it's here and knows what you speak:
 * it takes a tenth of a second or less, where Whisper takes about one. `told`: the language Whisper
 * heard in this recording (with 'auto', nobody knows before that).
 */
export function draftWith(a: { readonly model: VoiceModelId; readonly language: string; readonly told?: string | undefined; readonly parakeetHere: boolean }): { readonly model: VoiceModelId; readonly language: string } {
  const told = a.told && /^[a-z]{2,3}$/.test(a.told) ? a.told : undefined;
  const language = a.language === 'auto' ? (told ?? 'auto') : a.language;
  if (a.model !== 'parakeet' && a.parakeetHere && language !== 'auto' && voiceKnows('parakeet', language)) return { model: 'parakeet', language };
  // Knowing the language already, Whisper needn't listen for it again.
  return { model: a.model, language: VOICE_MODELS[a.model].kind === 'whisper' ? language : a.language };
}
