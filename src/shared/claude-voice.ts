/**
 * Claude Code's own dictation as a way to write down what you say: when it's used, and the language
 * it's told. Data and rules only: the window and the daemon both import it. No imports.
 */

/** The languages Claude Code's dictation knows (code.claude.com/docs/en/voice-dictation). */
export const CLAUDE_VOICE_LANGUAGES = ['cs', 'da', 'nl', 'en', 'fr', 'de', 'el', 'hi', 'id', 'it', 'ja', 'ko', 'no', 'pl', 'pt', 'ru', 'es', 'sv', 'tr', 'uk'] as const;

const known = (code: string): boolean => (CLAUDE_VOICE_LANGUAGES as readonly string[]).includes(code);

/**
 * The language Claude is told (it writes down one at a time): the one you picked, else (Any) this
 * computer's (a locale, 'tr-TR'), else English. Undefined: you picked one it doesn't know.
 */
export function claudeVoiceLanguage(picked: string, locale: string): string | undefined {
  if (picked !== 'auto') return known(picked) ? picked : undefined;
  const code = locale.toLowerCase().split(/[-_]/)[0] ?? '';
  const its = code === 'nb' || code === 'nn' ? 'no' : code;
  return known(its) ? its : 'en';
}

/**
 * Whether dictation tries Claude first: you picked it, or left it to Beluga and listen to the
 * computer's own microphone (Claude Code opens that one itself, never another you picked).
 */
export function triesClaude(p: { readonly model: string; readonly mic: string; readonly language: string; readonly locale: string }): boolean {
  if (!claudeVoiceLanguage(p.language, p.locale)) return false;
  return p.model === 'claude' || (p.model === 'suggested' && !p.mic);
}
