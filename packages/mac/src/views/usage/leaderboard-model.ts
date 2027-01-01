import { BOARD_METRICS, type BoardMetric, type BoardPerson, type BoardRange, type BoardTokens, type BoardTotals, type LeaderboardView, boardStart, boardDailyTotal, boardTotals } from '../../../../../src/shared/leaderboard.js';
import { statDay } from '../../../../../src/shared/stats.js';

/**
 * The leaderboard's sums (BLG-904): each person's three numbers over a range, who leads each one
 * and by how much, and points for the podium: fixed points per unit of work (BLG-1220), so your
 * points come from your work only. Tokens spent count too (BLG-1257), on a scale that grows slowly.
 */

/** How each number is said: its name, and the words for "bob wrote 2× as much as you". */
export interface BoardWords {
  readonly label: string;
  /** What someone did, as a verb: "wrote", "merged", "kept agents working". */
  readonly verb: string;
  /** "as much as", "as many as", "as long as". */
  readonly as: string;
}

/** A race: each number, tokens spent among them (their points grow slowly: TOKEN_POINTS). */
export type RaceMetric = BoardMetric | 'tokens';
export const RACE_METRICS: readonly RaceMetric[] = [...BOARD_METRICS, 'tokens'];

export const BOARD_WORDS: Readonly<Record<RaceMetric, BoardWords>> = {
  chars: { label: 'Prompt characters', verb: 'wrote', as: 'as much as' },
  prs: { label: 'Pull requests merged', verb: 'merged', as: 'as many as' },
  agentMs: { label: 'Agent hours', verb: 'kept agents working', as: 'as long as' },
  tokens: { label: 'Tokens spent', verb: 'spent', as: 'as many tokens as' },
};

/** `points` for every `per` of a number. */
export interface PointRule {
  readonly per: number;
  readonly points: number;
}

/**
 * Points for work, the same for everyone and with no limit, so a friend doing more never lowers
 * your points: it can only pass you. Set so each number gives about a third of all points across
 * a real board: 1 point per 250 prompt characters, 5 per merged pull request, 1 per 20 minutes
 * of agent time.
 */
export const POINT_RULES: Readonly<Record<BoardMetric, PointRule>> = {
  chars: { per: 250, points: 1 },
  prs: { per: 1, points: 5 },
  agentMs: { per: 20 * 60_000, points: 1 },
};

/**
 * Points for tokens, a day: TOKEN_POINTS.per10x points for each 10× more, from TOKEN_POINTS.from
 * up (`per10x × log10(1 + tokens / from)`). People's tokens differ by hundreds of times (agents,
 * cache reads), so a fixed rate would make tokens either nothing or everything. On this scale a
 * day of 5 million gives about 9 points, 100 million about 24, 2 billion about 40, against
 * 50–150 for a working day's other numbers. Counted a day at a time, so a whole week of
 * billions is still only a part of the points. Like the rest, yours come from your tokens only.
 */
export const TOKEN_POINTS = { per10x: 12, from: 1_000_000 } as const;

/** Points for one day's tokens (TOKEN_POINTS). */
export const dayTokenPoints = (tokens: number): number => (tokens > 0 ? TOKEN_POINTS.per10x * Math.log10(1 + tokens / TOKEN_POINTS.from) : 0);

/** Points for someone's tokens over `range`: each day's, summed. */
export function tokenPointsOf(tokens: BoardTokens | undefined, range: BoardRange, now: number): number {
  if (!tokens) return 0;
  const from = boardStart(range, now);
  const to = statDay(now);
  let sum = 0;
  for (const [key, n] of Object.entries(tokens)) if (key >= from && key <= to) sum += dayTokenPoints(n);
  return sum;
}

/** Points by where they came from. */
export type BoardParts = Readonly<Record<RaceMetric, number>>;

export interface BoardRow {
  readonly person: BoardPerson;
  readonly totals: BoardTotals;
  /** All parts, summed. */
  readonly points: number;
  /** Where the points came from: each number's. */
  readonly parts: BoardParts;
  /** 1 for the most points (people level share a place). */
  readonly place: number;
  /** Nothing has come from them yet. */
  readonly waiting: boolean;
}

export interface Lane {
  readonly person: BoardPerson;
  readonly value: number;
  /** Of the leader's (0–1). */
  readonly of: number;
  /** Their number against yours ("2.4×"); undefined for you, or when you have none. */
  readonly vsYou?: number;
}

export interface Race {
  readonly metric: RaceMetric;
  readonly lanes: readonly Lane[];
  /** The line above the lanes: who leads and by how much. */
  readonly headline: string;
}

/** "2.4×", "12×", "1.1×". */
export function times(n: number): string {
  if (!Number.isFinite(n)) return '∞';
  return `${n >= 10 ? Math.round(n).toLocaleString() : n.toFixed(1).replace(/\.0$/, '')}×`;
}

const nameOf = (p: BoardPerson): string => (p.me ? 'You' : p.name);
const inSentence = (p: BoardPerson): string => (p.me ? 'you' : p.name);

/** Places from points, best first: people level share a place. */
function placed<T extends { readonly points: number }>(rows: readonly T[]): Array<T & { place: number }> {
  const sorted = [...rows].sort((a, b) => b.points - a.points);
  return sorted.map((r) => ({ ...r, place: sorted.findIndex((x) => Math.round(x.points) === Math.round(r.points)) + 1 }));
}

/** Points per number for someone's totals, at POINT_RULES. */
export function pointsOf(totals: BoardTotals): BoardTotals {
  const of = (m: BoardMetric): number => (totals[m] * POINT_RULES[m].points) / POINT_RULES[m].per;
  return { chars: of('chars'), prs: of('prs'), agentMs: of('agentMs') };
}

/** Everyone on the board over `range`, with points and places. Your points depend on your work only. */
export function boardRows(view: LeaderboardView, range: BoardRange, now: number): BoardRow[] {
  const scored = view.people.map((person) => {
    const totals = boardTotals(person.days, range, now);
    const parts: BoardParts = { ...pointsOf(totals), tokens: tokenPointsOf(person.tokens, range, now) };
    return { person, totals, waiting: !person.days, parts, points: parts.chars + parts.prs + parts.agentMs + parts.tokens };
  });
  return placed(scored);
}

/** Who leads, in words: "bob wrote 2.4× as much as you", "You lead: 3× mia". */
export function headlineOf(metric: RaceMetric, lanes: readonly Lane[]): string {
  const [first, second] = lanes;
  if (!first || first.value <= 0) return 'Nobody yet in this stretch';
  if (!second || second.value <= 0) return first.person.me ? 'Only you so far' : `Only ${first.person.name} so far`;
  if (first.value === second.value) return `${nameOf(first.person)} and ${inSentence(second.person)} are level`;
  if (first.person.me) return `You lead: ${times(first.value / second.value)} ${second.person.name}`;
  const me = lanes.find((l) => l.person.me);
  if (me && me.value > 0) return `${first.person.name} ${BOARD_WORDS[metric].verb} ${times(first.value / me.value)} ${BOARD_WORDS[metric].as} you`;
  return `${first.person.name} leads: ${times(first.value / second.value)} ${inSentence(second.person)}`;
}

/** Someone's number for a race, or undefined when they don't send it (nothing yet; tokens from an older Mac). */
function raceValue(person: BoardPerson, metric: RaceMetric, range: BoardRange, now: number): number | undefined {
  if (metric === 'tokens') return person.tokens ? boardDailyTotal(person.tokens, range, now) : undefined;
  return person.days ? boardTotals(person.days, range, now)[metric] : undefined;
}

/** One race per number: everyone who sends it, most first. */
export function racesOf(view: LeaderboardView, range: BoardRange, now: number): Race[] {
  return RACE_METRICS.map((metric) => {
    const values = view.people.flatMap((person) => {
      const value = raceValue(person, metric, range, now);
      return value === undefined ? [] : [{ person, value }];
    });
    const top = Math.max(0, ...values.map((v) => v.value));
    const mine = values.find((v) => v.person.me)?.value ?? 0;
    const lanes = values
      .sort((a, b) => b.value - a.value || (a.person.me ? -1 : b.person.me ? 1 : a.person.name.localeCompare(b.person.name)))
      .map(({ person, value }): Lane => ({ person, value, of: top > 0 ? value / top : 0, ...(!person.me && mine > 0 ? { vsYou: value / mine } : {}) }));
    return { metric, lanes, headline: headlineOf(metric, lanes) };
  });
}

// ---------------------------------------------------------------- many friends

/** Standings rows shown before "Show all". */
export const STANDINGS_SHOWN = 8;
/** Figures under each number before "and N more". */
export const FIGURES_SHOWN = 4;
/** How close two faces on the shared line may be (of its length) before the lower one becomes a dot. */
export const FACE_GAP = 0.12;
/** Faces on the shared line at most (the leader and you among them); the rest are dots. */
export const FACES_SHOWN = 5;

/**
 * Which rows a list shows: the first `limit`, and you after them when you're further down (so you
 * always see where you stand). `hidden`: how many aren't shown; `gap`: you come after a jump.
 */
export function shortList<T extends { readonly person: BoardPerson }>(items: readonly T[], limit: number): { shown: T[]; hidden: number; gap: boolean } {
  if (items.length <= limit) return { shown: [...items], hidden: 0, gap: false };
  const head = items.slice(0, limit - 1);
  const me = items.findIndex((x) => x.person.me);
  const tail = me >= limit - 1 ? items[me]! : items[limit - 1]!;
  return { shown: [...head, tail], hidden: items.length - limit, gap: me > limit - 1 };
}

/**
 * How each one shows on the shared line: a face for the leader, for you, and for the next with room
 * around them (five faces at most); a small dot for the rest, so a crowd never piles up into a heap.
 */
export function markKinds(lanes: readonly Lane[], gap = FACE_GAP, most = FACES_SHOWN): Map<string, 'face' | 'dot'> {
  const out = new Map<string, 'face' | 'dot'>();
  const faces: number[] = [];
  const me = lanes.find((l) => l.person.me);
  const take = (l: Lane): void => {
    out.set(l.person.peerId, 'face');
    faces.push(l.of);
  };
  if (lanes[0]) take(lanes[0]);
  if (me && !out.has(me.person.peerId)) take(me);
  for (const l of lanes) {
    if (out.has(l.person.peerId)) continue;
    if (faces.length < most && faces.every((f) => Math.abs(f - l.of) >= gap)) take(l);
    else out.set(l.person.peerId, 'dot');
  }
  return out;
}

/** "ata, leo and 3 others". */
export function someNames(names: readonly string[], most = 3): string {
  if (names.length <= most) return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
  const rest = names.length - most;
  return `${names.slice(0, most).join(', ')} and ${rest} other${rest === 1 ? '' : 's'}`;
}

/** Has anyone friends on the board (beside you)? */
export const hasFriends = (view: LeaderboardView): boolean => view.people.some((p) => !p.me);
