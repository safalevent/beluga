import { languageName } from './language-name.js';
import type { TinyAsrSaid } from './tinyasr-engine.js';
import { TINYASR_KNOWS } from './voice-models.js';

/** Why something that was said isn't written down, in words for whoever spoke (the computer and the phone say the same). */
export const unknownLanguage = (language: string): string => `TinyASR writes down ${TINYASR_KNOWS}, not ${languageName(language)}`;
export const whyMissed = (said: TinyAsrSaid): string => (said.missed === 'language' ? `That sounds like ${languageName(said.language!)}, and TinyASR writes down ${TINYASR_KNOWS}` : 'TinyASR heard you, but couldn’t make out the words');
