import type { LogItem } from './store.js';
import { agentLabel } from '../shared/agent-label.js';
import type { SearchHit, SearchRange } from './work-store.js';
import { bm25Term, findsInside, idf, oneEditApart, stem, tokens } from '../shared/text-search.js';

export interface SearchSource {
  readonly channel: string;
  /** "api › add-auth", "Chat", "the group chat" */
  readonly place: string;
  readonly items: readonly LogItem[];
  readonly archived?: boolean;
  /** The chat's own name, when it has one: a match there means the chat is about it. */
  readonly title?: string;
}

/** Where a word is in a text: [start, end). */
export type Range = SearchRange;

/** A message of a chat that matches, and where. */
export interface ChatMatch {
  readonly id?: string;
  readonly ts: number;
  /** Every matched word, in the message's full text. */
  readonly ranges: readonly Range[];
}

/** One chat found for a query: what the screens show, its score and every match. */
export interface ChatResult extends SearchHit {
  readonly score: number;
  /** Every matching message, in chat order. */
  readonly matches: readonly ChatMatch[];
}

/** The most chats one search returns. */
const MAX_CHATS = 100;
/** Excerpts shown per chat. */
const EXCERPTS = 2;
/** About how long an excerpt is, and how much of it comes before the first match. */
const EXCERPT_WIDTH = 160;
const EXCERPT_LEAD = 40;

// Ranking weights. A chat's score is (content BM25 + title score) × coverage × recency.
/** A word in the title counts as 3 strong mentions: the chat is about it, not passing by it. */
const TITLE_WEIGHT = 3;
/** Coverage = (query words matched / query words) ^ this: a chat with both words beats one that repeats one. */
const COVERAGE_POWER = 2;
/** A chat from today scores up to 50% more than a very old one… */
const RECENCY_WEIGHT = 0.5;
/** …and that extra halves every 30 days. */
const RECENCY_HALF_LIFE = 30 * 86_400_000;
/** A word that only starts like the query word (typing "notif") counts a bit less than the same word. */
const PREFIX_WEIGHT = 0.8;
/** A word one letter off counts less still: it may be a different word. */
const TYPO_WEIGHT = 0.6;
/** A query word inside a longer word ("auth" in "OAuth", a Chinese word in a sentence) counts least: it is often part of another word. */
const INSIDE_WEIGHT = 0.4;
/** Words shorter than this never match by prefix, and query words shorter than TYPO_MIN never match by typo. */
const PREFIX_MIN = 4;
const TYPO_MIN = 5;

const textOf = (item: LogItem): { who: string; text: string } | undefined => {
  if (item.type === 'chat') return { who: item.name, text: item.text };
  if (item.type === 'agent') return item.text ? { who: agentLabel(item.agent, item.ownerName, false), text: item.text } : undefined;
  return item.type === 'system' ? { who: '', text: item.text } : undefined;
};

/**
 * Rank chats for a query, best first: one result per chat, with its best excerpts and every match.
 * Words match in any form (notify, notifications), by prefix and with a 1-letter typo; not every word must appear.
 * Pure: `now` sets how old each chat is.
 */
export function rankChats(query: string, sources: readonly SearchSource[], now: number, limit = MAX_CHATS): ChatResult[] {
  const terms = [...new Map(tokens(query).map((t) => [t.word, { raw: t.word, stem: stem(t.word) }])).values()];
  if (!terms.length) return [];
  const memo = new Map<string, readonly number[] | null>();
  const weightsOf = (word: string): readonly number[] | null => {
    let w = memo.get(word);
    if (w === undefined) {
      const weights = terms.map((term) => termWeight(word, term));
      w = weights.some((x) => x > 0) ? weights : null;
      memo.set(word, w);
    }
    return w;
  };
  const chats = sources.map((source) => scanChat(source, terms, weightsOf));
  const idfs = terms.map((_, t) => idf(chats.filter((c) => c.tf[t]! > 0 || c.titleBest[t]! > 0).length, chats.length));
  const average = chats.reduce((sum, c) => sum + c.length, 0) / Math.max(chats.length, 1);
  return chats
    .filter((c) => c.messages.length || c.titleRanges.length)
    .map((c) => {
      const content = terms.reduce((sum, _, t) => sum + bm25Term(c.tf[t]!, idfs[t]!, c.length, average), 0);
      const title = terms.reduce((sum, _, t) => sum + TITLE_WEIGHT * idfs[t]! * c.titleBest[t]!, 0);
      const matched = terms.filter((_, t) => c.tf[t]! > 0 || c.titleBest[t]! > 0).length;
      const recency = 1 + RECENCY_WEIGHT * 0.5 ** (Math.max(0, now - c.ts) / RECENCY_HALF_LIFE);
      const score = (content + title) * (matched / terms.length) ** COVERAGE_POWER * recency;
      return { c, score };
    })
    .sort((a, b) => b.score - a.score || b.c.ts - a.c.ts || a.c.source.channel.localeCompare(b.c.source.channel))
    .slice(0, limit)
    .map(({ c, score }) => resultOf(c, score, idfs));
}

/** Split a text into plain and matched parts, to draw the matches marked. `ranges` are sorted and don't overlap. */
export function segments(text: string, ranges: readonly Range[]): { text: string; match: boolean }[] {
  const out: { text: string; match: boolean }[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) out.push({ text: text.slice(at, start), match: false });
    out.push({ text: text.slice(start, end), match: true });
    at = end;
  }
  if (at < text.length || !out.length) out.push({ text: text.slice(at), match: false });
  return out;
}

interface Term {
  readonly raw: string;
  readonly stem: string;
}

interface ScannedMessage {
  readonly item: LogItem;
  readonly who: string;
  readonly text: string;
  readonly ts: number;
  readonly ranges: Range[];
  /** Per query word, its best match weight in this message. */
  readonly best: number[];
}

interface ScannedChat {
  readonly source: SearchSource;
  readonly ts: number;
  /** Words in the whole chat, for BM25 length normalisation. */
  readonly length: number;
  /** Per query word, its weighted mentions in the chat. */
  readonly tf: number[];
  readonly titleBest: number[];
  readonly titleRanges: Range[];
  readonly messages: ScannedMessage[];
}

/** How well a text word matches a query word: 1 the same family, less by prefix or typo, 0 not at all. */
function termWeight(word: string, term: Term): number {
  const s = stem(word);
  if (s === term.stem || word === term.raw) return 1;
  if (Math.min(s.length, term.stem.length) >= PREFIX_MIN && (s.startsWith(term.stem) || term.stem.startsWith(s))) return PREFIX_WEIGHT;
  if (term.raw.length >= TYPO_MIN && s.length >= PREFIX_MIN && (oneEditApart(s, term.stem) || oneEditApart(word, term.raw))) return TYPO_WEIGHT;
  if (findsInside(term.raw) && word.includes(term.raw)) return INSIDE_WEIGHT;
  return 0;
}

function scanChat(source: SearchSource, terms: readonly Term[], weightsOf: (word: string) => readonly number[] | null): ScannedChat {
  const tf = new Array<number>(terms.length).fill(0);
  const messages: ScannedMessage[] = [];
  let length = 0;
  let ts = 0;
  for (const item of source.items) {
    const said = shownTs(item);
    if (said > ts) ts = said;
    const found = textOf(item);
    if (!found) continue;
    const words = tokens(found.text);
    length += words.length;
    const { ranges, best } = matchWords(words, terms, weightsOf, tf);
    if (ranges.length) messages.push({ item, who: found.who, text: found.text, ts: said, ranges, best });
  }
  const title = matchWords(source.title ? tokens(source.title) : [], terms, weightsOf);
  return { source, ts, length, tf, titleBest: title.best, titleRanges: title.ranges, messages };
}

/** Where the query words are among `words`, and each one's best weight; adds the weights to `tf` when given. */
function matchWords(words: ReturnType<typeof tokens>, terms: readonly Term[], weightsOf: (word: string) => readonly number[] | null, tf?: number[]): { ranges: Range[]; best: number[] } {
  const ranges: Range[] = [];
  const best = new Array<number>(terms.length).fill(0);
  for (const w of words) {
    const weights = weightsOf(w.word);
    if (!weights) continue;
    ranges.push(rangeOf(w, terms, weights));
    for (let t = 0; t < terms.length; t++) {
      const x = weights[t]!;
      if (x > best[t]!) best[t] = x;
      if (tf) tf[t]! += x;
    }
  }
  return { ranges, best };
}

/** The whole word, or only the query word inside it when that is all that matched ("Auth" of "OAuth"). */
function rangeOf(w: ReturnType<typeof tokens>[number], terms: readonly Term[], weights: readonly number[]): Range {
  if (Math.max(...weights) !== INSIDE_WEIGHT) return [w.start, w.end];
  const raw = terms[weights.indexOf(INSIDE_WEIGHT)]!.raw;
  const at = w.word.indexOf(raw);
  return [w.start + at, w.start + at + raw.length];
}

function resultOf(c: ScannedChat, score: number, idfs: readonly number[]): ChatResult {
  const weight = (m: ScannedMessage) => m.best.reduce((sum, x, t) => sum + x * idfs[t]!, 0);
  const excerpts = [...c.messages]
    .sort((a, b) => weight(b) - weight(a) || b.ranges.length - a.ranges.length || b.ts - a.ts)
    .slice(0, EXCERPTS)
    .map((m) => ({ ...idOf(m.item), ts: m.ts, who: m.who, ...excerptOf(m.text, m.ranges) }));
  const { source } = c;
  return {
    channel: source.channel,
    place: source.place,
    ...(source.title ? { title: source.title } : {}),
    ...(source.archived ? { archived: true } : {}),
    ts: c.ts,
    score,
    count: c.messages.length,
    titleRanges: c.titleRanges,
    excerpts,
    matches: c.messages.map((m) => ({ ...idOf(m.item), ts: m.ts, ranges: m.ranges })),
  };
}

/** The text around the first match, whitespace collapsed, about EXCERPT_WIDTH long, with the ranges moved to it. */
function excerptOf(text: string, ranges: readonly Range[]): { text: string; ranges: Range[] } {
  let flat = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    at.push(flat.length);
    const space = /\s/.test(text[i]!);
    if (!space) flat += text[i];
    else if (flat.length && !flat.endsWith(' ')) flat += ' ';
  }
  at.push(flat.length);
  const moved: Range[] = ranges.map(([a, b]) => [at[a]!, at[b - 1]! + 1]);
  let start = Math.max(0, moved[0]![0] - EXCERPT_LEAD);
  if (start > 0) {
    const space = flat.indexOf(' ', start);
    if (space >= 0 && space < moved[0]![0]) start = space + 1;
  }
  let end = Math.min(flat.length, start + EXCERPT_WIDTH);
  if (end < flat.length) {
    const space = flat.lastIndexOf(' ', end);
    if (space > moved[0]![1]) end = space;
  }
  const lead = start > 0 ? 1 : 0;
  const body = flat.slice(start, end).trimEnd();
  return {
    text: (lead ? '…' : '') + body + (end < flat.length ? '…' : ''),
    ranges: moved.filter(([a, b]) => a >= start && b <= start + body.length).map(([a, b]) => [a - start + lead, b - start + lead]),
  };
}

/** A shared chat's earlier message arrived later than it was said: the chat draws it at `said.ts`. */
const shownTs = (item: LogItem): number => (item.type === 'system' && item.said?.ts) || item.ts;
const idOf = (item: LogItem): { id?: string } => (item.id ? { id: item.id } : {});
