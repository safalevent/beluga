import uFuzzy from '@leeoniya/ufuzzy';
import type { TaskMention } from '../shared/task-refs.js';

/**
 * How the "@" lists rank what's typed (BLG-1843): uFuzzy finds and sorts the matches; this only
 * says how good a match is, so the lists can put their sections best first. Not in shared/task-refs:
 * the phone bundles that file, and has no "@" list.
 */

/** 0 the very name, 1 it starts with the words, 2 a word of it does, 3 inside a word, 4 with a typo. */
export type Tier = 0 | 1 | 2 | 3 | 4;

export interface Match<T> {
  readonly item: T;
  readonly tier: Tier;
}

/** Equal matches stay in the order given. */
const STABLE: uFuzzy.Options = { compare: () => 0 };
// Any script's letters, as uFuzzy's README gives them (its defaults know a-z only, and are several times faster).
const ANY_SCRIPT: uFuzzy.Options = {
  ...STABLE,
  unicode: true,
  interSplit: "[^\\p{L}\\d']+",
  intraSplit: '\\p{Ll}\\p{Lu}',
  interBound: '[^\\p{L}\\d]',
  intraBound: '\\p{L}\\d|\\d\\p{L}|\\p{Ll}\\p{Lu}',
  intraChars: "[\\p{L}\\d']",
  intraContr: "'\\p{L}{1,2}\\b",
};
/** Each finds more than the one before: words from their start, words from anywhere, one typo in a word. */
const passes = (letters: uFuzzy.Options): readonly uFuzzy[] => [new uFuzzy({ ...letters, interLft: 1 }), new uFuzzy(letters), new uFuzzy({ ...letters, intraMode: 1 })];
const LATIN = passes(STABLE);
const OTHER = passes(ANY_SCRIPT);
/** As it's searched: no accents, and no apostrophes, so "dont", "don't" and "don’t" are one word. */
export const plain = (text: string): string => uFuzzy.latinize(text).replace(/['’‘ʼ`´]/g, '');
/** Longer than this, no typos: uFuzzy writes out each possible one, and a long paste crashed the app (its issue #65). */
const MAX_TYPO_LENGTH = 25;
/** Up to three words in any order (six searches). */
const ANY_ORDER = 3;

/** The items one of whose texts matches what's typed, best first. "bob:" and the like are names being spelled out: only what starts with it. */
export function rank<T>(typed: string, items: readonly T[], textsOf: (item: T) => readonly string[]): Match<T>[] {
  const lower = typed.toLowerCase();
  if (typed.includes(':')) {
    return items.flatMap((item) => {
      const hit = textsOf(item).find((t) => t.toLowerCase().startsWith(lower));
      return hit === undefined ? [] : [{ item, tier: hit.length === typed.length ? 0 : 1 } as const];
    });
  }
  const words = plain(typed).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!words) return [];
  const texts: string[] = [];
  const owner: T[] = [];
  for (const item of items) {
    for (const t of textsOf(item)) {
      texts.push(plain(t));
      owner.push(item);
    }
  }
  const found = new Map<T, Tier>();
  // One or two letters: only the start of a word. "@safal's" is safal's something, not safal with a typo.
  const tries = /[^a-z\d ]/i.test(words) ? OTHER : LATIN;
  tries.slice(0, words.length < 3 ? 1 : words.length > MAX_TYPO_LENGTH || /['’]s$/i.test(typed) ? 2 : 3).forEach((pass, p) => {
    const [idxs, info, order] = pass.search(texts, words, ANY_ORDER, Infinity);
    const hits = info && order ? order.map((o) => ({ at: info.idx[o]!, start: info.start[o]! })) : (idxs ?? []).map((at) => ({ at, start: -1 }));
    for (const { at, start } of hits) {
      const tier: Tier = p === 0 ? (start === 0 ? 1 : 2) : p === 1 ? 3 : 4;
      if (!found.has(owner[at]!)) found.set(owner[at]!, tier);
    }
  });
  const name = plain(typed).toLowerCase();
  for (const item of found.keys()) if (textsOf(item).some((t) => plain(t).toLowerCase() === name)) found.set(item, 0);
  return [...found].map(([item, tier]) => ({ item, tier })).sort((a, b) => a.tier - b.tier);
}

/** As `rank`, for titles: from two letters, never digits alone ("@24" is a task's key or nothing). */
export const rankTitles = <T>(typed: string, items: readonly T[], titleOf: (item: T) => string): Match<T>[] =>
  typed.length < 2 || /^[\d-]+$/.test(typed) ? [] : rank(typed, items, (i) => [titleOf(i)]);

/** A worktree's files, made ready once so that each key only looks through them. */
export interface FileIndex {
  readonly paths: readonly string[];
  /** Each path's file name, as it's searched. */
  readonly names: readonly string[];
}

export const nameOf = (file: string): string => file.slice(file.lastIndexOf('/') + 1);
export const indexFiles = (paths: readonly string[]): FileIndex => ({ paths, names: paths.map((p) => plain(nameOf(p)).toLowerCase()) });

/** `rank` sees at most this many names: the shortest ones, those that start with what's typed first. */
const MAX_RANKED = 2000;
/** Above this many files, no typos: looking for them reads every name slowly (13 ms a key here, 139 ms at ten times more). */
const MAX_TYPO_FILES = 50_000;

/** As `rankTitles`, for the names of very many files: `rank` gets only the names that have the words, or all of them for a typo when none does. */
export function rankFiles(typed: string, index: FileIndex): Match<string>[] {
  const words = plain(typed).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (typed.length < 2 || !words.length || /^[\d-]+$/.test(typed)) return [];
  // By name length, as the list is sorted: no sorting of a hundred thousand hits.
  const starts: string[][] = [];
  const has: string[][] = [];
  index.names.forEach((name, i) => {
    if (!words.every((w) => name.includes(w))) return;
    ((name.startsWith(words[0]!) ? starts : has)[name.length] ??= []).push(index.paths[i]!);
  });
  const hits: string[] = [];
  for (const some of [...starts, ...has]) {
    if (hits.length >= MAX_RANKED) break;
    if (some) hits.push(...some.slice(0, MAX_RANKED));
  }
  const from = hits.length ? hits : index.paths.length <= MAX_TYPO_FILES ? index.paths : [];
  return rankTitles(typed, from, nameOf).sort((a, b) => a.tier - b.tier || nameOf(a.item).length - nameOf(b.item).length || a.item.length - b.item.length);
}

/** Rows of one kind, and how good the best of them is. */
export interface Section<R> {
  readonly tier: Tier;
  readonly rows: readonly R[];
}

export const section = <T, R>(matches: readonly Match<T>[], row: (item: T) => R): Section<R> => ({ tier: matches[0]?.tier ?? 4, rows: matches.map((m) => row(m.item)) });

/** The sections one after another, the one with the best match first (each stays whole, under its heading); as given when equal. */
export const bestFirst = <R>(sections: readonly Section<R>[]): R[] => [...sections].sort((a, b) => a.tier - b.tier).flatMap((s) => s.rows);

/** How many tasks the "@" list offers at once. */
export const MAX_TASK_SUGGESTIONS = 6;

/** How many of other projects' tasks it offers, below everything else. */
export const MAX_ELSEWHERE_SUGGESTIONS = 3;

/** "BLG-24" → BLG and 24. */
function partsOf(key: string): { prefix: string; digits: string } {
  const dash = key.lastIndexOf('-');
  return { prefix: key.slice(0, dash).toUpperCase(), digits: key.slice(dash + 1) };
}

/** What a typed "@…" says of a key: "blg-24", "BLG24", "24", "BLG" (undefined: it isn't key-shaped). */
function typedKey(typed: string): { prefix: string; digits: string } | undefined {
  const dash = /^([A-Za-z][A-Za-z0-9]{0,11})-(\d{0,6})$/.exec(typed);
  if (dash) return { prefix: dash[1]!.toUpperCase(), digits: dash[2]! };
  const glued = /^([A-Za-z]{0,12})(\d{0,6})$/.exec(typed);
  return glued && typed ? { prefix: glued[1]!.toUpperCase(), digits: glued[2]! } : undefined;
}

/** How well a task's key answers what's typed (undefined: not at all). `strict`: only its whole prefix. */
function keyTier(want: { prefix: string; digits: string } | undefined, key: string, strict: boolean): Tier | undefined {
  if (!want) return undefined;
  const have = partsOf(key);
  if (strict ? want.prefix !== have.prefix : !have.prefix.startsWith(want.prefix)) return undefined;
  if (!want.digits) return strict || want.prefix.length >= 2 ? 2 : undefined;
  if (have.digits === want.digits) return want.prefix === have.prefix ? 0 : 1;
  return have.digits.startsWith(want.digits) ? 2 : undefined;
}

/**
 * Which tasks come first in the "@" list (BLG-575): Ready ones (to start), then the ones under way
 * (In Progress, In Review…), then the Backlog, then closed ones (Done, Canceled).
 */
function statusOrder(task: TaskMention): number {
  if (task.open === false || task.status === 'done' || task.status === 'canceled') return 3;
  if (task.status === 'todo') return 0;
  if (task.status === 'backlog') return 2;
  return 1;
}

/**
 * The tasks a typed "@…" (without the @) may mean, best first: the very key, its near misses
 * ("BLG24", "24" → BLG-24), then keys it starts and words of titles by status (BLG-575), then the
 * looser title matches (inside a word, a typo), by status too. `strict` (another project's tasks):
 * its whole prefix, or four letters of its title, no typos.
 */
export function matchTasks(typed: string, tasks: readonly TaskMention[], max = MAX_TASK_SUGGESTIONS, { strict = false }: { readonly strict?: boolean } = {}): Match<TaskMention>[] {
  if (!typed) return [];
  const want = typedKey(typed);
  const num = (t: TaskMention): number => Number(partsOf(t.key).digits) || 0;
  const byKey = tasks
    .flatMap((item) => {
      const tier = keyTier(want, item.key, strict);
      return tier === undefined ? [] : [{ item, tier }];
    })
    .sort((a, b) => num(a.item) - num(b.item));
  const has = new Set(byKey.map((m) => m.item));
  const letters = typed.replace(/[^\p{L}\p{N}]/gu, '').length;
  const rest = tasks.filter((t) => !has.has(t)).sort((a, b) => num(a) - num(b));
  const byTitle = strict && letters < 4 ? [] : rankTitles(typed, rest, (t) => t.title).filter((m) => !strict || m.tier < 4);
  // A title's first word is worth no more than its others here: the status says which comes first.
  const step = (m: Match<TaskMention>): number => (has.has(m.item) ? m.tier : Math.max(m.tier, 2));
  return [...byKey, ...byTitle].sort((a, b) => step(a) - step(b) || statusOrder(a.item) - statusOrder(b.item)).slice(0, max);
}
