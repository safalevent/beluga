/**
 * Your name as you typed it ("Safa Levent", "Ayşe") and the short handle rooms and @mentions use
 * ("SafaLevent", "Ayse"; BLG-1229). Friends on the network see the name as typed; rooms keep the
 * handle, since their protocol (and older Beluga) takes only letters, digits, ".", "-" and "_".
 */

/** Longest name as typed (the network's NameSchema). */
export const MAX_DISPLAY_NAME = 64;
/** Longest handle (a room's name). */
export const MAX_HANDLE = 32;

/** Letters that don't come apart into a plain letter and a mark. */
const PLAIN: Readonly<Record<string, string>> = { ı: 'i', İ: 'I', ß: 'ss', æ: 'ae', Æ: 'AE', ø: 'o', Ø: 'O', œ: 'oe', Œ: 'OE', đ: 'd', Đ: 'D', ł: 'l', Ł: 'L', þ: 'th', Þ: 'Th' };

/** The name as typed, tidied: one space between words, no control characters, at most 64 characters. */
export function displayNameOf(raw: string): string {
  return raw
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DISPLAY_NAME)
    .trim();
}

/** The handle for a name: accents off (ş → s, ı → i), then only letters, digits, ".", "-" and "_". */
export function handleOf(name: string): string {
  return name
    .replace(/[ıİßæÆøØœŒđĐłŁþÞ]/g, (c) => PLAIN[c] ?? c)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\w.-]/g, '')
    .slice(0, MAX_HANDLE);
}
