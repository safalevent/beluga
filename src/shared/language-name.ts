/** For the phone, whose JavaScript has no Intl.DisplayNames: the languages people here are most likely to speak. */
const NAMES: Readonly<Record<string, string>> = {
  ar: 'Arabic', az: 'Azerbaijani', bg: 'Bulgarian', bn: 'Bengali', cs: 'Czech', da: 'Danish', de: 'German', el: 'Greek', en: 'English', es: 'Spanish', fa: 'Persian', fi: 'Finnish', fr: 'French',
  he: 'Hebrew', hi: 'Hindi', hr: 'Croatian', hu: 'Hungarian', id: 'Indonesian', it: 'Italian', ja: 'Japanese', ko: 'Korean', nl: 'Dutch', no: 'Norwegian', pl: 'Polish', pt: 'Portuguese', ro: 'Romanian',
  ru: 'Russian', sk: 'Slovak', sr: 'Serbian', sv: 'Swedish', th: 'Thai', tr: 'Turkish', uk: 'Ukrainian', ur: 'Urdu', vi: 'Vietnamese', zh: 'Chinese',
};

/** "Turkish", from "tr" ("another language" if nothing here knows the code). */
export function languageName(code: string): string {
  if (NAMES[code]) return NAMES[code];
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    return name && name !== code ? name : 'another language';
  } catch {
    return 'another language';
  }
}
