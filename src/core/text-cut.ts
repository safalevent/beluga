/** Text cut to a length without leaving half a character (an emoji is two UTF-16 units) at the cut. */

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;
const splitsPair = (text: string, at: number): boolean => at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at));

/** The first `max` characters at most. */
export const headOf = (text: string, max: number): string => (text.length <= max ? text : text.slice(0, splitsPair(text, max) ? max - 1 : max));

/** The last `max` characters at most. */
export function tailOf(text: string, max: number): string {
  if (text.length <= max) return text;
  const at = text.length - max;
  return text.slice(splitsPair(text, at) ? at + 1 : at);
}
