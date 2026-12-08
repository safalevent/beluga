import { BOARD_METRICS, type BoardMetric, type BoardPerson, type BoardRange, type BoardTotals, type LeaderboardView, boardTotals } from '../../../../../src/shared/leaderboard.js';

/**
 * The leaderboard's sums (BLG-904): each person's three numbers over a range, who leads each one
 * and by how much, and points for the podium: fixed points per unit of work (BLG-1220), so your
 * points come from your work only.
 */

/** How each number is said: its name, and the words for "bob wrote 2× as much as you". */
export interface BoardWords {
  readonly label: string;
  /** What someone did, as a verb: "wrote", "merged", "kept agents working". */
  readonly verb: string;
  /** "as much as", "as many as", "as long as". */
  readonly as: string;
}

export const BOARD_WORDS: Readonly<Record<BoardMetric, BoardWords>> = {
  chars: { label: 'Prompt characters', verb: 'wrote', as: 'as much as' },
  prs: { label: 'Pull requests merged', verb: 'merged', as: 'as many as' },
  agentMs: { label: 'Agent hours', verb: 'kept agents working', as: 'as long as' },
};

/** `points` for every `per` of a number. */
export interface PointRule {
  readonly per: number;
  readonly points: number;
}

/**
 * Points for work, the same for everyone and with no limit, so a friend doing more never lowers
 * your points: it can only pass you. Set so each number gives about a third of all points across
 * a real board: 1 point per 250 prompt characters, 10 per merged pull request, 1 per 20 minutes
 * of agent time.
 */
export const POINT_RULES: Readonly<Record<BoardMetric, PointRule>> = {
  chars: { per: 250, points: 1 },
  prs: { per: 1, points: 10 },
  agentMs: { per: 20 * 60_000, points: 1 },
};

export interface BoardRow {
  readonly person: BoardPerson;
  readonly totals: BoardTotals;
  /** Up to 100 per number, summed. */
  readonly points: number;
  /** Where the points came from: each number's (0–100). */
  readonly parts: BoardTotals;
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
  readonly metric: BoardMetric;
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
    const parts = pointsOf(totals);
    return { person, totals, waiting: !person.days, parts, points: parts.chars + parts.prs + parts.agentMs };
  });
  return placed(scored);
}

/** Who leads, in words: "bob wrote 2.4× as much as you", "You lead: 3× mia". */
export function headlineOf(metric: BoardMetric, lanes: readonly Lane[]): string {
  const [first, second] = lanes;
  if (!first || first.value <= 0) return 'Nobody yet in this stretch';
  if (!second || second.value <= 0) return first.person.me ? 'Only you so far' : `Only ${first.person.name} so far`;
  if (first.value === second.value) return `${nameOf(first.person)} and ${inSentence(second.person)} are level`;
  if (first.person.me) return `You lead: ${times(first.value / second.value)} ${second.person.name}`;
  const me = lanes.find((l) => l.person.me);
  if (me && me.value > 0) return `${first.person.name} ${BOARD_WORDS[metric].verb} ${times(first.value / me.value)} ${BOARD_WORDS[metric].as} you`;
  return `${first.person.name} leads: ${times(first.value / second.value)} ${inSentence(second.person)}`;
}

/** One race per number: everyone with something, most first. */
export function racesOf(view: LeaderboardView, range: BoardRange, now: number): Race[] {
  return BOARD_METRICS.map((metric) => {
    const values = view.people.filter((p) => p.days).map((person) => ({ person, value: boardTotals(person.days, range, now)[metric] }));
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

/** Has anyone friends on the board (beside you)? */
export const hasFriends = (view: LeaderboardView): boolean => view.people.some((p) => !p.me);
