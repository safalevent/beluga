import { segments } from './read-only.js';

/**
 * A search's pattern is text it looks for, not a file it reads (Ratel B2): `git grep npmrc` was
 * refused as if it opened ~/.npmrc. withoutSearchPatterns leaves out the pattern of each plain
 * grep, rg or git grep in a command, so the secret check (policy.ts mentionsSecret) judges only
 * what the command reads. Anything it can't be sure of is left as it is (and judged as before):
 * an option it doesn't know, a redirect or a substitution, a program run through another.
 */

interface SearchFlags {
  /** Short options that take no value. */
  readonly bare: string;
  /** Short options whose value is not a file the pattern could be mistaken for. */
  readonly valued: string;
}

const GREP: SearchFlags = { bare: 'ivwxclLnhHoqsrREFGPzaI', valued: 'ABCmdD' };
const SEARCHES: Readonly<Record<string, SearchFlags>> = {
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  rg: { bare: 'ivwxclnNoqsuSFPzaHLpU', valued: 'ABCmgtTMjrE' },
  'git grep': { bare: 'ivwxclLnhHoqrEFGPzaIWp', valued: 'ABCm' },
};

/** Long options that take no value (one with `=value` is read either way). */
const LONG_BARE = new Set([
  '--ignore-case', '--recursive', '--line-number', '--fixed-strings', '--extended-regexp', '--perl-regexp', '--word-regexp', '--count', '--files-with-matches',
  '--files-without-match', '--no-color', '--color', '--hidden', '--no-ignore', '--smart-case', '--cached', '--untracked', '--no-index', '--heading', '--no-heading',
  '--with-filename', '--no-filename', '--only-matching', '--quiet', '--null', '--invert-match', '--multiline', '--follow', '--text', '--json', '--vimgrep', '--column',
]);

/** A redirect or a substitution: what the segment reads isn't only its words. */
const NOT_PLAIN = /[<>`]|\$\(/;

interface Token {
  readonly start: number;
  readonly end: number;
  readonly word: string;
}

/** A segment's words with where each is, quotes spanning spaces, quotes and backslashes taken out. */
function tokens(segment: string): Token[] {
  const out: Token[] = [];
  const re = /(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\])+/g;
  for (const m of segment.matchAll(re)) out.push({ start: m.index, end: m.index + m[0].length, word: m[0].replace(/['"\\]/g, '') });
  return out;
}

/** The search a segment is, and where its arguments start. */
function searchOf(toks: readonly Token[]): { flags: SearchFlags; from: number; git: boolean } | undefined {
  const first = toks[0]?.word;
  if (first === 'git' && toks[1]?.word === 'grep') return { flags: SEARCHES['git grep']!, from: 2, git: true };
  const flags = first === undefined ? undefined : SEARCHES[first];
  return flags ? { flags, from: 1, git: false } : undefined;
}

/** The tokens that are patterns, or undefined when the segment can't be read for sure. */
function patternTokens(toks: readonly Token[]): Set<number> | undefined {
  const search = searchOf(toks);
  if (!search) return undefined;
  const patterns = new Set<number>();
  const positional: number[] = [];
  let patternFile = false;
  let ended = false;
  for (let i = search.from; i < toks.length; i++) {
    const w = toks[i]!.word;
    if (ended || w === '-' || !w.startsWith('-')) {
      positional.push(i);
      continue;
    }
    if (w === '--') {
      // git grep: what follows is paths only.
      if (search.git && !patterns.size && !patternFile && !positional.length) return undefined;
      ended = true;
      continue;
    }
    if (w.startsWith('--')) {
      const [name, value] = w.includes('=') ? [w.slice(0, w.indexOf('=')), true] : [w, false];
      if (name === '--regexp') value ? patterns.add(i) : patterns.add(++i);
      else if (name === '--file') {
        patternFile = true;
        if (!value) i++;
      } else if (!value && !LONG_BARE.has(name)) return undefined;
      continue;
    }
    for (let k = 1; k < w.length; k++) {
      const c = w[k]!;
      if (search.flags.bare.includes(c)) continue;
      const attached = k < w.length - 1;
      if (c === 'e') patterns.add(attached ? i : ++i);
      else if (c === 'f') {
        patternFile = true;
        if (!attached) i++;
      } else if (search.flags.valued.includes(c)) {
        if (!attached) i++;
      } else return undefined;
      break;
    }
  }
  // Options are read wherever they stand: with -e or -f anywhere, every other word is a file.
  if (!patterns.size && !patternFile) {
    if (!positional.length) return undefined;
    patterns.add(positional[0]!);
  }
  return patterns;
}

/** One segment without its pattern(s), or as it is. */
function segmentWithoutPattern(segment: string): string {
  if (NOT_PLAIN.test(segment)) return segment;
  const toks = tokens(segment);
  const patterns = patternTokens(toks);
  if (!patterns?.size) return segment;
  return toks
    .filter((_, i) => !patterns.has(i))
    .map((t) => segment.slice(t.start, t.end))
    .join(' ');
}

/**
 * The command with each search's pattern left out, or undefined when nothing was (then judge the
 * command as it is). Segments are rejoined on new lines: no secret's name spans a separator.
 */
export function withoutSearchPatterns(command: string): string | undefined {
  const parts = segments(command);
  if (!parts) return undefined;
  const kept = parts.map(segmentWithoutPattern);
  return kept.some((s, i) => s !== parts[i]) ? kept.join('\n') : undefined;
}
