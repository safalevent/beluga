/**
 * The outline of the pond a visitor comes out of, at any moment: water that runs out from one point,
 * is stirred by what goes through it, and draws together again. Pure: a time in, paths out. Times are
 * in ms and are the CSS's too (Leap.tsx hands them over), so the water moves with the one in it.
 */

/** It is through the surface this long after the water starts to run, and its leap and its dive take this long. */
export const FROM = 130;
export const LEAP = 920;
export const DIVE = 620;
/** The water starts to close just before its tail is under, and takes this long. */
const CLOSES = 270;
export const CLOSE_AT = DIVE - 70;
/** All of it, in and out. */
export const IN_MS = FROM + LEAP + 420;
export const OUT_MS = CLOSE_AT + CLOSES + 60;

const CX = 110;
const CY = 30;
const RX = 102;
const RY = 22.5;
const POINTS = 26;

interface Stir {
  readonly at: number;
  readonly by: number;
  /** How long until it is a third of what it was. */
  readonly for: number;
}
/** What stirs the water: running out, breaking through, landing; and going under. */
const IN: readonly Stir[] = [
  { at: 0, by: 0.15, for: 150 },
  { at: FROM + 40, by: 0.05, for: 170 },
  { at: FROM + LEAP * 0.65, by: 0.085, for: 230 },
];
const OUT: readonly Stir[] = [{ at: DIVE * 0.56, by: 0.1, for: 190 }];

/** A spring let go at 0, on its way to 1: `response` s to swing once, `damping` 1 would not go past it. */
const spring = (ms: number, response: number, damping: number): number => {
  if (ms <= 0) return 0;
  const t = ms / 1000;
  const w = (2 * Math.PI) / response;
  const d = w * Math.sqrt(1 - damping * damping);
  return 1 - Math.exp(-damping * w * t) * (Math.cos(d * t) + ((damping * w) / d) * Math.sin(d * t));
};

/** From 1 to 0: it gathers itself a little wider, then is gone at its fastest. */
const drawIn = (u: number): number => {
  const x = Math.min(1, Math.max(0, u));
  return 1 - x * x * (2.5 * x - 1.5);
};

const n = (x: number): string => x.toFixed(2);

/** A closed curve through the points, round at each. */
function round(points: ReadonlyArray<readonly [number, number]>): string {
  const at = (i: number): readonly [number, number] => points[(i + points.length) % points.length]!;
  let d = `M${n(at(0)[0])} ${n(at(0)[1])}`;
  for (let i = 0; i < points.length; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return `${d}Z`;
}

export interface PondShape {
  /** All of the water, and its deeper middle. */
  readonly water: string;
  readonly deep: string;
  /** The water in front of the one in it. */
  readonly front: string;
  /** How far open it is, across and in depth, for the light on it. */
  readonly open: readonly [number, number];
}

export function pondAt(way: 'in' | 'out', ms: number): PondShape {
  const closing = (ms - CLOSE_AT) / CLOSES;
  // It runs out to all sides at once, and on its way back it is a drop again, not a line.
  const gx = way === 'in' ? spring(ms, 0.33, 0.66) : drawIn(closing + 0.07);
  const gy = way === 'in' ? spring(ms - 6, 0.29, 0.6) : drawIn(closing);
  const stir = (way === 'in' ? IN : OUT).reduce((sum, s) => (ms < s.at ? sum : sum + s.by * Math.min(1, (ms - s.at) / 45) * Math.exp(-(ms - s.at) / s.for)), 0) + (way === 'out' && closing > 0 ? 0.08 * closing : 0);
  const wave = (a: number, late: number): number => {
    const t = (ms - late) / 1000;
    return stir * (0.6 * Math.sin(2 * a + 17 * t) + 0.45 * Math.sin(3 * a - 21 * t + 1.1) + 0.25 * Math.sin(5 * a + 26 * t));
  };
  const edge = (size: number, late: number): Array<readonly [number, number]> =>
    Array.from({ length: POINTS }, (_, i) => {
      const a = (i / POINTS) * 2 * Math.PI;
      const w = wave(a, late);
      return [CX + RX * size * gx * (1 + 0.4 * w) * Math.cos(a), CY + RY * size * gy * (1 + 1.7 * w) * Math.sin(a)] as const;
    });
  const water = edge(1, 0);
  // The near half of it, up to a line across that rises and falls with the rest.
  const near = water.slice(0, POINTS / 2 + 1).map(([x, y]) => [CX + (x - CX) * 0.965, CY + (y - CY) * 0.95] as const);
  const line = [0.75, 0.5, 0.25].map((u, i) => {
    const [from, to] = [near[0]!, near.at(-1)!];
    return [to[0] + (from[0] - to[0]) * (1 - u), CY + 4 * gy + 26 * stir * Math.sin(ms / 38 + i * 2.1) + (i % 2 ? 1.6 : -1.2) * gy] as const;
  });
  return { water: round(water), deep: round(edge(0.79, 45)), front: round([...near, ...line]), open: [gx, gy] };
}
