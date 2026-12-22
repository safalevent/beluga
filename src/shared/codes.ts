/**
 * What a pasted or typed code is (BLG-1652), so any box that takes one opens the right door: a
 * factory invite opens Join a Factory, a computer's code stays in Add a Computer. Pure, browser-safe.
 *
 * Links say what they are. A bare 12-character code may not: a factory's codes (A–Z and 2–9) and a
 * computer's or friend's (Crockford: 0–9 and A–Z without U, I, L and O read as 1 and 0) share most
 * letters. A U is only a factory's; a 0 or 1 never is. Anything else is `either`.
 */

export type CodeKind =
  /** A factory invite: its link, or a code only a factory makes. */
  | 'factory'
  /** Another computer of yours: its link, or a code only a computer or friend makes. */
  | 'computer'
  /** A phone's pairing link. */
  | 'phone'
  /** A friend's (add) or a group's (join) invite link. */
  | 'friend'
  /** A task or a chat. */
  | 'task'
  | 'chat'
  /** A 12-character code that could be a factory's or a computer's. */
  | 'either'
  | 'unknown';

export interface CodeRead {
  readonly kind: CodeKind;
  /** Which app's link it is: beluga-pre:// links are Beluga Pre's. Undefined for a bare code. */
  readonly channel?: 'stable' | 'pre';
}

/** A link of either channel, read as beluga:// (every parser knows that one). */
export const asBelugaLink = (text: string): string => text.replace(/^(\s*)beluga-pre:\/\//i, '$1beluga://');

const LINKS: ReadonlyArray<readonly [RegExp, CodeKind]> = [
  [/^factory[/?#]/, 'factory'],
  [/^computer[/?#]/, 'computer'],
  [/^device[/?#]/, 'phone'],
  [/^(add|join)[/?#]/, 'friend'],
  [/^task\//, 'task'],
  [/^chat\//, 'chat'],
];

/** What a pasted or typed text is. */
export function kindOfCode(text: string): CodeRead {
  const trimmed = text.trim();
  const link = /^(beluga|beluga-pre|klaud):\/\/(.*)$/is.exec(trimmed);
  if (link) {
    const channel = link[1]!.toLowerCase() === 'beluga-pre' ? 'pre' : 'stable';
    const rest = link[2]!;
    const hit = LINKS.find(([re]) => re.test(rest));
    return { kind: hit ? hit[1] : 'unknown', channel };
  }
  const code = trimmed.replace(/[\s-]/g, '').toUpperCase();
  if (!/^[0-9A-Z]{12}$/.test(code)) return { kind: 'unknown' };
  // As Join a Factory takes it (INVITE_CODE_RE in shared/factory.ts).
  const factoryMay = /^[A-Z2-9]{12}$/.test(code);
  // A computer's code is read loosely (O as 0, I and L as 1): only U is never one of its letters.
  const computerMay = !code.includes('U');
  if (factoryMay && computerMay) return { kind: 'either' };
  if (factoryMay) return { kind: 'factory' };
  if (computerMay) return { kind: 'computer' };
  return { kind: 'unknown' };
}
