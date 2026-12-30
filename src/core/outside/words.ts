import { createHash } from 'node:crypto';
import { WHALE_POST_ID, WHALE_POST_MARK } from '../../shared/outside.js';
import { botOf } from '../sentinel/bot.js';
import { callsIt } from '../sentinel/bot-names.js';
import type { Sentinel } from '../sentinel/model.js';
import { WHALE_WORD } from './model.js';

/**
 * Which whale a message means, and how an answer looks before it leaves (docs/outside.md). Pure
 * functions: what must never go wrong quietly is here, and tested.
 */

/** Nothing: not joined by anything, not seen, and it breaks a mention. */
const GAP = '\u200b';

/**
 * An answer that calls nobody. A whale repeats what it read, and what it read may hold an @everyone:
 * every @ gets a gap after it, also one written as an HTML entity, and a link to a person's Linear
 * profile (Linear reads it as a mention) is broken.
 */
export const callsNobody = (text: string): string =>
  text
    .replace(/&(?=#|commat;)/gi, '&amp;')
    .replace(/[@＠]/g, (at) => `${at}${GAP}`)
    .replace(/(linear\.app\/[^\s/]+\/)(profiles?\/)/gi, `$1${GAP}$2`)
    .replace(/<!--/g, '<!\u200b--');

const WORD_AT_START = new RegExp(`^\\s{0,3}${WHALE_WORD}(?=\\s|$)[ \\t]*`, 'i');

/**
 * What a comment says to a whale: from a line that starts with /whale to the comment's end; undefined
 * when no line does. A quoted line, or one in a code block, is something somebody shows, not says.
 */
export function saidToWhale(body: string): string | undefined {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  let fence: string | undefined;
  for (const [i, line] of lines.entries()) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
      continue;
    }
    if (!fence && WORD_AT_START.test(line)) return [line.replace(WORD_AT_START, ''), ...lines.slice(i + 1)].join('\n').trim();
  }
  return undefined;
}

export type Meant =
  | { readonly whale: Sentinel; readonly text: string }
  /** More than one has that name, or none was named and there is no one to go on with. */
  | { readonly among: readonly Sentinel[] };

const rest = (said: string, name: string): string => said.slice(name.length).replace(/^[\s,:;.!?–—-]+/, '').trim();

/** The whale `said` starts with the name of; else the one talked to last there; else the only one there is. */
export function whaleMeant(said: string, whales: readonly Sentinel[], last?: string): Meant {
  const text = said.trim();
  const lower = text.toLowerCase();
  const startsWith = (name: string): boolean => lower.startsWith(name.toLowerCase()) && !/^[\p{L}\p{N}_]/u.test(text.slice(name.length));
  const whole = whales.filter((w) => startsWith(botOf(w).name)).sort((a, b) => botOf(b).name.length - botOf(a).name.length);
  if (whole[0]) {
    const same = whole.filter((w) => botOf(w).name.toLowerCase() === botOf(whole[0]!).name.toLowerCase());
    return same.length > 1 ? { among: same } : { whale: whole[0], text: rest(text, botOf(whole[0]).name) };
  }
  const word = /^[\p{L}\p{N}_'’]+/u.exec(text)?.[0];
  const called = word ? whales.filter((w) => callsIt(botOf(w).name, word)) : [];
  if (called.length === 1) return { whale: called[0]!, text: rest(text, word!) };
  if (called.length > 1) return { among: called };
  const on = whales.find((w) => w.id === last) ?? (whales.length === 1 ? whales[0] : undefined);
  return on ? { whale: on, text } : { among: whales };
}

/** Who can be talked to there, when nobody was named. */
export function whoIsHere(whales: readonly Sentinel[], how: string): string {
  const names = whales.slice(0, 20).map((w) => `- ${botOf(w).name}: ${w.name}`);
  return [`Which whale do you mean? Start with its name, like “${`${how} ${botOf(whales[0]!).name}`.trim()}”.`, ...names].join('\n');
}

/** An answer in pieces no longer than the app takes, cut between lines or words where there are any. */
export function inPieces(text: string, max: number): string[] {
  const out: string[] = [];
  let left = text.trim();
  while (left.length > max) {
    const part = left.slice(0, max);
    const at = Math.max(part.lastIndexOf('\n'), part.lastIndexOf(' '));
    // Never through the middle of a character of two units.
    const cut = at > max / 2 ? at : /[\uD800-\uDBFF]$/.test(part) ? max - 1 : max;
    out.push(left.slice(0, cut).trimEnd());
    left = left.slice(cut).trimStart();
  }
  return left ? [...out, left] : out;
}

// ---- what says that a whale wrote it, where it is posted as its owner (shared/outside.ts, isWhalePost, knows it again)

/** A comment posted as the owner: who really wrote it, in the first line, and a mark no reader sees. */
export const signed = (text: string, whale: string | undefined, owner: string, hidden?: string): string =>
  [`**${callsNobody(whale ?? 'Beluga')}** (${whale ? 'a whale' : 'the app'} that works for ${callsNobody(owner)}, not ${callsNobody(owner)} in person):`, '', callsNobody(text), ...(hidden === undefined ? [] : ['', `${WHALE_POST_MARK} re=${hidden} -->`])].join('\n');

/** The comment a whale's answer is to (none: it says no). */
export const answerTo = (body: string): string | undefined => new RegExp(`${WHALE_POST_MARK} re=([\\w-]{1,80}) -->`).exec(body)?.[1];

/**
 * Linear drops what a reader can't see, so there the mark is in the comment's own id, which the one
 * who posts it may choose: a UUID that starts with these eight.
 */
export const markedId = (uuid: string): string => `${WHALE_POST_ID}${uuid.slice(WHALE_POST_ID.length)}`;

/** The id of the one answer to a comment on Linear: the same on every computer, so that two of them can't both post it. */
export function answerId(comment: string): string {
  const h = createHash('sha256').update(comment).digest('hex');
  return markedId(`${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`);
}
