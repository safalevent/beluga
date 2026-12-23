/**
 * The voice pill's bars, the same on the desktop, in the widget over other apps and on the phone:
 * your voice comes in at the middle and ripples out to both ends, tall in the middle and small
 * dots at the ends. Numbers only: each screen draws them its own way. No imports, runs anywhere
 * (each function is a 'worklet', so the phone can call them on its UI thread).
 */

/** Odd, so one bar is the middle. */
export const PILL_BARS = 23;
/** How long your voice takes from the middle to an end. */
const RIPPLE_MS = 300;
/** How long the levels are kept: enough for the ripple. */
export const PILL_KEEP_MS = RIPPLE_MS + 100;

export interface PillLevel {
  /** When, in ms (any clock, the same as `now`). */
  readonly at: number;
  /** 0 to 1. */
  readonly level: number;
}

/** The level at a time, between the two around it; after the newest, the newest. */
export function levelAt(levels: readonly PillLevel[], at: number): number {
  'worklet';
  for (let i = levels.length - 1; i >= 0; i--) {
    const a = levels[i]!;
    if (a.at > at) continue;
    const b = levels[i + 1];
    if (!b || b.at <= a.at) return a.level;
    return a.level + ((b.level - a.level) * (at - a.at)) / (b.at - a.at);
  }
  return 0;
}

/** How much of the height a bar may take, by its distance from the middle (0) to an end (1). */
export function pillEnvelope(d: number): number {
  'worklet';
  const c = Math.cos((Math.min(1, d) * Math.PI) / 2);
  return 0.06 + 0.94 * c * c;
}

/**
 * Where each bar wants to be, 0 (a dot) to 1 (full height). `listening`: your voice. Else
 * (getting ready, writing the last of it): a slow wave passing through.
 */
export function pillTarget(bar: number, now: number, levels: readonly PillLevel[], listening: boolean): number {
  'worklet';
  const mid = (PILL_BARS - 1) / 2;
  const d = Math.abs(bar - mid) / mid;
  if (!listening) return 0.05 + 0.3 * pillEnvelope(d * 0.8) * (0.5 + 0.5 * Math.sin(now / 170 - bar * 0.55));
  // Neighbours differ a little, as a voice's do; the same each time, so nothing flickers.
  const grain = 0.82 + 0.18 * Math.cos(bar * 2.4);
  // A quiet voice still moves it: small levels count for more.
  return Math.min(1, 1.25 * Math.pow(levelAt(levels, now - d * RIPPLE_MS), 0.8) * pillEnvelope(d) * grain);
}

/** One frame closer (`dt` ms): quick up, slower down, the same at any frame rate. */
export function pillEase(from: number, to: number, dt: number): number {
  'worklet';
  return from + (to - from) * (1 - Math.exp(-dt / (to > from ? 45 : 130)));
}
