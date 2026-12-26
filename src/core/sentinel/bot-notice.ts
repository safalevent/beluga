import { formatMetric } from './metrics.js';
import { type MetricSeries, type RunSummary, type Sentinel, firstLine } from './model.js';

/**
 * What a sentinel notices by itself (docs/sentinel-bots.md): a number far from its usual, the same
 * failure again, messages nobody opens, a round number passed. Worked out here from what it already
 * keeps, so noticing costs no agent; only what you tap (or let it do) does. Pure.
 */
export interface Way {
  /** The answer, on its button. */
  readonly label: string;
  /** What its agent is asked when you tap it; none: an answer is all it is. */
  readonly ask?: string;
  /** Looking is all it takes: it may start this by itself when you let it. */
  readonly alone?: true;
}
export interface Notice {
  /** Told once under this name (see `quietFor`). */
  readonly key: string;
  /** Not again for this long. */
  readonly quietFor: number;
  readonly text: string;
  /** What it offers to do about it, as a question; not said when it only tells you. */
  readonly offer?: string;
  /** The number it is about, shown with it. */
  readonly metric?: string;
  /** What you can answer, the most useful first. None: it only tells you. */
  readonly ways: readonly Way[];
}

const DAY = 86_400_000;
const FEWEST = 8;
const LOOK_BACK = 30;
/** How many spreads away counts as far, and at least this part of its usual. */
const FAR = 5;
const PART = 0.25;

const median = (all: readonly number[]): number => {
  const s = [...all].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Its usual value, and how far from it is far; undefined: too little to say what is usual. */
export function usualOf(values: readonly number[]): { readonly mid: number; readonly far: number } | undefined {
  if (values.length < FEWEST) return undefined;
  const mid = median(values);
  // By the middle distance from the middle: one wild day doesn't widen it.
  const spread = 1.4826 * median(values.map((v) => Math.abs(v - mid)));
  return { mid, far: Math.max(spread * FAR, Math.abs(mid) * PART, Number.EPSILON) };
}

function unusual(m: MetricSeries): Notice | undefined {
  const values = m.points.map((p) => p.value);
  const now = values.at(-1);
  const before = values.at(-2);
  const usual = usualOf(values.slice(-LOOK_BACK - 1, -1));
  if (now === undefined || before === undefined || !usual) return undefined;
  const off = (v: number): boolean => Math.abs(v - usual.mid) > usual.far;
  // Said when it leaves its usual, not again while it stays away.
  if (!off(now) || off(before)) return undefined;
  const up = now > usual.mid;
  const good = m.better === 'none' ? undefined : up === (m.better === 'up');
  const is = formatMetric(now, m.unit);
  const was = formatMetric(usual.mid, m.unit);
  return {
    key: `number:${m.name}`,
    quietFor: 3 * DAY,
    metric: m.name,
    text: good ? `Something good: ${m.label} is ${is}. It’s usually around ${was}.` : `${m.label} is ${is}, and it’s usually around ${was}. That’s not like it.`,
    ...(good ? {} : { offer: 'Shall I find out why?' }),
    ways: [
      { label: 'Find Out Why', ask: `${m.label} is ${is} now, and it is usually around ${was}. Find out why, as far as you can look, and tell me in a few lines what is behind it and what you could do about it.`, alone: true },
      { label: good ? 'Nice, Carry On' : 'I Know About It' },
    ],
  };
}

const ROUND = [1, 2, 5];
/** The highest round number (100, 200, 500, 1,000…) that `to` reached and `from` had not. */
export function roundPassed(from: number, to: number): number | undefined {
  if (to < 100 || to <= from) return undefined;
  const steps = Array.from({ length: Math.floor(Math.log10(to)) + 1 }, (_, k) => ROUND.map((r) => r * 10 ** k)).flat().filter((x) => x >= 100 && x <= to && x > from);
  return steps.at(-1);
}

function passed(m: MetricSeries): Notice | undefined {
  if (m.better !== 'up' || m.unit !== 'count') return undefined;
  const values = m.points.map((p) => p.value);
  const now = values.at(-1);
  if (now === undefined || values.length < 3) return undefined;
  const round = roundPassed(Math.max(...values.slice(0, -1)), now);
  return round === undefined ? undefined : { key: `round:${m.name}:${round}`, quietFor: 3650 * DAY, metric: m.name, text: `${formatMetric(round)} ${m.label.toLowerCase()}. We just passed it.`, ways: [] };
}

/** A failure's reason without what changes each time (ids, times, line numbers). */
const reasonOf = (r: RunSummary): string => (firstLine(r.why ?? r.headline ?? '', 200) ?? '').toLowerCase().replace(/[\d]+/g, '#').trim();

function again(runs: readonly RunSummary[]): Notice | undefined {
  const [now, before] = runs.filter((r) => r.state === 'done' || r.state === 'failed');
  if (now?.state !== 'failed' || before?.state !== 'failed') return undefined;
  const reason = reasonOf(now);
  if (!reason || reason !== reasonOf(before)) return undefined;
  return {
    key: `again:${reason.slice(0, 80)}`,
    quietFor: 7 * DAY,
    text: 'That’s the same problem twice in a row.',
    offer: 'Shall I look into it?',
    ways: [{ label: 'Look Into It', ask: 'Your last two runs failed with the same problem. Look into why, and tell me in a few lines what it is and what you can do about it. When it is in your own steps, fix them.', alone: true }, { label: 'Leave It' }],
  };
}

const UNOPENED = 6;
function unopened(n: number): Notice | undefined {
  if (n < UNOPENED) return undefined;
  return {
    key: 'unopened',
    quietFor: 45 * DAY,
    text: `You haven’t opened my last ${n}.`,
    offer: 'Shall I come less often?',
    ways: [
      { label: 'Only When It Matters', ask: 'From now on, tell me only when something needs me or really changed. Change yourself so that a run with nothing that matters says nothing.' },
      { label: 'Once a Week', ask: 'From now on, do it once a week and sum up the week.' },
      { label: 'Keep Them Coming' },
    ],
  };
}

/** The one thing worth saying after a run; what it said already stays unsaid until its time is over. */
export function noticeOf(input: { readonly sentinel: Pick<Sentinel, 'id'>; /** Newest first. */ readonly runs: readonly RunSummary[]; readonly metrics: readonly MetricSeries[]; readonly unopened: number; readonly said: Readonly<Record<string, number>>; readonly now: number }): Notice | undefined {
  const numbers = input.metrics.filter((m) => m.kind === 'number');
  const all = [again(input.runs), ...numbers.map(unusual), ...numbers.map(passed), unopened(input.unopened)];
  return all.find((n): n is Notice => n !== undefined && !(input.said[n.key] !== undefined && input.now - input.said[n.key]! < n.quietFor));
}
