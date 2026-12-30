import { YOUR_COMPUTER } from './assistant.js';
import { type ClaudeVoiceLanguage, claudeVoiceLanguage } from './claude-voice.js';
/**
 * Speaking instead of typing (the phone's Ask sheet, BLG-139): which models write down speech,
 * where they run (TinyASR, on the computer and on the phone), the
 * presets the phone's Settings › Voice offers, and the one Beluga suggests. Data only: the daemon and the
 * phone app both import it. No imports, runs anywhere.
 */

export type VoiceWhere = 'phone' | 'mac';
/** TinyASR. The others are what an older Beluga has: a computer your phone reaches, or a friend's in a call. */
export const VOICE_MODEL_IDS = ['tinyasr', 'whisper-base', 'whisper-turbo', 'parakeet'] as const;
export type VoiceModelId = (typeof VOICE_MODEL_IDS)[number];

export interface VoiceModel {
  readonly id: VoiceModelId;
  readonly label: string;
  /** The languages it knows ('all': Whisper's ~100, and it tells which one you speak). */
  readonly languages: 'all' | readonly string[];
}

const HF = 'https://huggingface.co';
/** Parakeet TDT 0.6B v3: English and 24 European languages (no Turkish, no Asian languages). */
export const PARAKEET_LANGUAGES = ['bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'sk', 'sl', 'es', 'sv', 'ru', 'uk'] as const;

/** One of TinyASR's files: gzipped, checked against `sha256` when it comes and each time it's loaded. */
export interface TinyAsrPin {
  readonly name: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
  /** What it's for: finding the speech, hearing which language it is, or writing that language down. */
  readonly for: 'speech' | 'language' | TinyAsrLanguage;
}

/** What TinyASR writes down. It is told one of them: with 'auto' it hears which of these it is. */
export const TINYASR_LANGUAGES = ['en', 'tr', 'it'] as const;
/** Them in words. */
export const TINYASR_KNOWS = 'English, Turkish and Italian';
export type TinyAsrLanguage = (typeof TINYASR_LANGUAGES)[number];

/** Another revision: change it here with the sizes and hashes (its "Files" page shows them), and measure it again. */
const TINYASR_REVISION = '0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239';
const tinyAsrFile = (name: string, bytes: number, sha256: string, what: TinyAsrPin['for']): TinyAsrPin => ({ name, url: `${HF}/TelegramMessenger/TinyASR/resolve/${TINYASR_REVISION}/models/${name}`, bytes, sha256, for: what });
/** No file is for English alone: of those with it, `en-ru-uk` made the fewest mistakes, so Italian's own file isn't used for it. */
export const TINYASR_FILES: readonly TinyAsrPin[] = [
  tinyAsrFile('silero_vad.onnx.gz', 1_936_861, '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13', 'speech'),
  tinyAsrFile('tinylid.bin.gz', 3_877_996, '40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876', 'language'),
  tinyAsrFile('en-ru-uk.tzf.gz', 33_400_935, '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53', 'en'),
  tinyAsrFile('tr-az.tzf.gz', 31_313_496, '8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78', 'tr'),
  tinyAsrFile('en-es-it-pt.tzf.gz', 32_201_841, '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20', 'it'),
];

export const TINYASR_BYTES = TINYASR_FILES.reduce((n, f) => n + f.bytes, 0);
/** Their folder, in ~/.beluga/voice and in the phone app's documents: another revision gets another. */
export const TINYASR_FOLDER = `tinyasr-${TINYASR_REVISION.slice(0, 8)}`;

export const VOICE_MODELS: Readonly<Record<VoiceModelId, VoiceModel>> = {
  tinyasr: { id: 'tinyasr', label: 'TinyASR', languages: TINYASR_LANGUAGES },
  'whisper-base': { id: 'whisper-base', label: 'Whisper Base', languages: 'all' },
  'whisper-turbo': { id: 'whisper-turbo', label: 'Whisper Turbo', languages: 'all' },
  parakeet: { id: 'parakeet', label: 'Parakeet', languages: PARAKEET_LANGUAGES },
};

/** A size in words: "57 MB", "1.2 GB" (MiB, as phones show them). */
export function voiceSize(bytes: number): string {
  const mb = bytes / 1_048_576;
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** The languages Settings offers ('auto': the model tells). Claude knows them all. */
export const VOICE_LANGUAGES: ReadonlyArray<{ readonly code: string; readonly label: string }> = [
  { code: 'auto', label: 'Any (it tells)' },
  { code: 'en', label: 'English' },
  { code: 'tr', label: 'Türkçe' },
  { code: 'de', label: 'Deutsch' },
  { code: 'fr', label: 'Français' },
  { code: 'es', label: 'Español' },
  { code: 'it', label: 'Italiano' },
  { code: 'pt', label: 'Português' },
  { code: 'nl', label: 'Nederlands' },
  { code: 'pl', label: 'Polski' },
  { code: 'ru', label: 'Русский' },
  { code: 'uk', label: 'Українська' },
  { code: 'ja', label: '日本語' },
  { code: 'zh', label: '中文' },
];

/** The model knows this language ('auto' always: TinyASR and Parakeet then guess among their own). */
export function voiceKnows(model: VoiceModelId, language: string): boolean {
  const l = VOICE_MODELS[model].languages;
  return l === 'all' || language === 'auto' || l.includes(language);
}

export interface VoiceChoice {
  readonly where: VoiceWhere;
  readonly model: VoiceModelId;
  /** A language code, or 'auto'. */
  readonly language: string;
  /** Claude Code's dictation on the computer writes it down first, told this language; the model only when it can't. */
  readonly claude?: ClaudeVoiceLanguage;
}

export const VOICE_PRESET_IDS = ['claude', 'mac', 'phone'] as const;
export type VoicePresetId = (typeof VOICE_PRESET_IDS)[number];

export interface VoicePreset {
  readonly id: VoicePresetId;
  readonly label: string;
  readonly where: VoiceWhere;
  /** One line: what it costs and what it's good at. */
  readonly sub: string;
}

export const VOICE_PRESETS: readonly VoicePreset[] = [
  { id: 'claude', label: `Claude, on ${YOUR_COMPUTER}`, where: 'mac', sub: 'Live · goes to Anthropic' },
  { id: 'mac', label: `TinyASR, on ${YOUR_COMPUTER}`, where: 'mac', sub: TINYASR_KNOWS },
  { id: 'phone', label: 'TinyASR, on this phone', where: 'phone', sub: `Works offline · ${voiceSize(TINYASR_BYTES)}, once` },
];

/** What Beluga knows when it suggests a preset. */
export interface VoiceSituation {
  /** The computer can write down speech (it has SINCE.voice). */
  readonly macVoice: boolean;
  /** Claude Code's dictation can run on the computer (it has SINCE.claudeVoice, and didn't say it can't). */
  readonly macClaude?: boolean;
  /** The phone's own language, a locale ('tr-TR'): what Claude is told when none is picked. */
  readonly locale?: string;
  /** The language you speak ('auto': not said). */
  readonly language: string;
}

/**
 * The suggestion: Claude on the computer when it can (as on the computer itself: the words come while
 * you speak). Else TinyASR there (faster, and nothing to download on the phone), else on the phone.
 */
export function suggestVoice(s: VoiceSituation): VoicePresetId {
  if (s.macClaude && claudeVoiceLanguage(s.language, s.locale ?? '')) return 'claude';
  return s.macVoice ? 'mac' : 'phone';
}

/** What you set: follow the suggestion, or a preset. */
export interface VoiceSetting {
  readonly preset: 'suggested' | VoicePresetId;
  readonly language: string;
}
export const DEFAULT_VOICE: VoiceSetting = { preset: 'suggested', language: 'auto' };

/** What the setting means now. */
export function resolveVoice(set: VoiceSetting, s: Omit<VoiceSituation, 'language'>): VoiceChoice {
  const language = set.language || 'auto';
  const preset = set.preset === 'suggested' ? suggestVoice({ ...s, language }) : set.preset;
  const claude = preset === 'claude' && s.macClaude ? claudeVoiceLanguage(language, s.locale ?? '') : undefined;
  return { where: preset === 'phone' ? 'phone' : 'mac', model: 'tinyasr', language, ...(claude ? { claude } : {}) };
}

/** What to ask the computer for: TinyASR, or the one of an older Beluga's models that suits the language. */
export const computerModel = (language: string, macWhisper: boolean): VoiceModelId => (!macWhisper ? 'tinyasr' : language === 'en' ? 'parakeet' : 'whisper-turbo');

/** Before TinyASR, a phone had presets of its own for Whisper and Parakeet, and your own where and model ('custom'). */
const OLD_PRESETS: Readonly<Record<string, VoicePresetId>> = { quick: 'phone', 'best-phone': 'phone', 'mac-fast': 'mac' };

/** Coerce what was stored (an older or broken value) to a setting. */
export function coerceVoice(v: unknown): VoiceSetting {
  if (!v || typeof v !== 'object') return DEFAULT_VOICE;
  const o = v as Record<string, unknown>;
  const language = typeof o.language === 'string' && /^(auto|[a-z]{2,3})$/.test(o.language) ? o.language : 'auto';
  const preset = o.preset === 'custom' ? o.where : (OLD_PRESETS[String(o.preset)] ?? o.preset);
  return { preset: VOICE_PRESET_IDS.includes(preset as VoicePresetId) ? (preset as VoicePresetId) : 'suggested', language };
}
