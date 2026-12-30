/**
 * A whale talked to from outside Beluga (docs/sentinel-bots.md, Talked to from outside): where it
 * can be, and what a message that came from there carries. Browser-safe.
 */
export const OUTSIDE_APPS = ['slack', 'github', 'linear', 'discord', 'telegram'] as const;
export type OutsideApp = (typeof OUTSIDE_APPS)[number];

export const OUTSIDE_NAMES: Readonly<Record<OutsideApp, string>> = { slack: 'Slack', github: 'GitHub', linear: 'Linear', discord: 'Discord', telegram: 'Telegram' };

/** Where one whale can be talked to. None: only in Beluga, as every whale starts. */
export interface OutsideReach {
  readonly apps: readonly OutsideApp[];
  /** Others there may ask what it found. Its owner always may. */
  readonly others: boolean;
}

/** On a message in a whale's chat that was written somewhere else. */
export interface OutsideMark {
  readonly app: OutsideApp;
  /** Who wrote it, as that app names them. */
  readonly who: string;
  /** The place there, in words ("#bugs", "acme/web#12"). */
  readonly where?: string;
  readonly url?: string;
  /** The whale's owner wrote it (checked by that app's account). */
  readonly owner: boolean;
  /** The factory it was answered from, while its owner's computers were off. */
  readonly on?: string;
}

/** "Mia in #bugs on Slack". */
export const outsideWords = (m: OutsideMark): string => `${m.who}${m.where ? ` in ${m.where}` : ''} on ${OUTSIDE_NAMES[m.app]}`;

/** What a whale's answer carries where it is posted from its owner's account: no reader sees it. */
export const WHALE_POST_MARK = '<!-- beluga:whale';
/** The first eight of the comment's id, on Linear: it may drop what no reader sees. */
export const WHALE_POST_ID = 'be109a5e';
const SIGNED = /^\s*\*{0,2}[^\n]{1,80}?\*{0,2} \((?:a whale|the app) that works for [^\n]{1,200}, not [^\n]{1,200} in person\):/;

/**
 * Whether a whale wrote this comment on GitHub or Linear, though it is from a person's account: by its
 * mark, its first line, or its id there. Also a teammate's. Nothing may start or answer because of it.
 */
export const isWhalePost = (text: string, id = ''): boolean => text.includes(WHALE_POST_MARK) || SIGNED.test(text) || id.toLowerCase().startsWith(WHALE_POST_ID);
