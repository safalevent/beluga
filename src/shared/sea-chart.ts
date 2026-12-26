/**
 * A number's history as the sea its whale swims in (docs/sentinel-bots.md, Widgets): the line is the
 * water's surface, it fills the widget to its edges, and the whale floats where the newest value is.
 * One geometry for the dashboard, the desktop and the phone. Pure: numbers in, SVG paths out.
 */
export interface SeaBox {
  readonly width: number;
  readonly height: number;
  /** Room kept over the highest value (the whale's back needs some). */
  readonly top: number;
  /** Water under the lowest one: there is always some. */
  readonly floor: number;
  /** From the newest value to the right edge: the whale is there, and the water goes on. */
  readonly right: number;
  /** Calm, low water from the left edge to here, under the words; the history begins after it (none: at the edge). */
  readonly left?: number;
}
export interface SeaPoint {
  readonly x: number;
  readonly y: number;
  /** Which of the values. */
  readonly i: number;
}
export interface SeaShape {
  readonly line: string;
  readonly fill: string;
  /** Behind it, a little higher and later: water has more than one wave. */
  readonly back: string;
  readonly at: readonly SeaPoint[];
  readonly last: SeaPoint;
  /** How it lies in the water there, in degrees: up with a rising number, down with a falling one. */
  readonly tilt: number;
  readonly high: SeaPoint;
  readonly low: SeaPoint;
}

/** More values than this are drawn as this many: a wave needs no more. */
const MOST = 48;
const f = (n: number): string => n.toFixed(1);

/** The values to draw: every one, or evenly spaced ones with the first, the last, the highest and the lowest among them. */
export function thinned(values: readonly number[], most = MOST): readonly number[] {
  if (values.length <= most) return values.map((_, i) => i);
  const keep = new Set([values.indexOf(Math.max(...values)), values.indexOf(Math.min(...values))]);
  for (let k = 0; k < most; k++) keep.add(Math.round((k / (most - 1)) * (values.length - 1)));
  return [...keep].sort((a, b) => a - b);
}

/** Soft bends, never past a value: what lies between two is between them. */
function through(points: ReadonlyArray<{ readonly x: number; readonly y: number }>): string {
  return points.reduce((d, p, i) => {
    if (!i) return `M${f(p.x)} ${f(p.y)}`;
    const q = points[i - 1]!;
    const mid = f((q.x + p.x) / 2);
    return `${d}C${mid} ${f(q.y)} ${mid} ${f(p.y)} ${f(p.x)} ${f(p.y)}`;
  }, '');
}

/** One value, or none, is a calm sea half way up. */
export function seaShape(values: readonly number[], box: SeaBox): SeaShape {
  const { width, height } = box;
  const shown = values.length ? values : [0];
  const lo = Math.min(...shown);
  const hi = Math.max(...shown);
  const room = Math.max(1, height - box.top - box.floor);
  const y = (v: number): number => (hi === lo ? box.top + room * 0.55 : box.top + (1 - (v - lo) / (hi - lo)) * room);
  const start = Math.min(box.left ?? 0, width * 0.6);
  const end = Math.max(start + 1, width - box.right);
  const at = thinned(shown).map((i): SeaPoint => ({ i, x: shown.length === 1 ? end : start + (i / (shown.length - 1)) * (end - start), y: y(shown[i]!) }));
  const last = at.at(-1)!;
  const before = at.at(-2);
  // The water goes on past the newest value, and past both edges, so no end of the line is seen.
  const calm = height - box.floor * 0.9;
  const surface = [...(start ? [{ x: -8, y: calm }, { x: start * 0.72, y: calm + 2 }] : [{ x: -8, y: at[0]!.y }]), ...at, { x: end + box.right * 0.62, y: Math.min(height - 4, last.y + 5) }, { x: width + 8, y: last.y + 1 }];
  const line = through(surface);
  const rise = Math.min(9, box.top * 0.4 + 3);
  const behind = through(surface.map((p, i) => ({ x: p.x + (i && i < surface.length - 1 ? 9 : 0), y: Math.max(3, p.y - rise + (i % 2 ? 3 : -1)) })));
  const close = `V${f(height + 2)}H-8Z`;
  const slope = before && last.x > before.x ? (Math.atan2(last.y - before.y, Math.max(26, last.x - before.x)) * 180) / Math.PI : 0;
  const by = (better: (a: number, b: number) => boolean): SeaPoint => at.reduce((best, p) => (better(shown[p.i]!, shown[best.i]!) ? p : best));
  return { line, fill: `${line}${close}`, back: `${behind}${close}`, at, last, tilt: Math.max(-14, Math.min(14, slope * 0.5)), high: by((a, b) => a > b), low: by((a, b) => a < b) };
}

/** Bars out of the water: where each stands and how high, the newest last. */
export function seaBars(values: readonly number[], box: SeaBox): ReadonlyArray<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number }> {
  if (!values.length) return [];
  const hi = Math.max(...values, 0) || 1;
  const step = (box.width - box.right) / values.length;
  const width = Math.max(3, Math.min(44, step * 0.68));
  return values.map((v, i) => {
    const high = Math.max(2, (Math.max(0, v) / hi) * (box.height - box.top - box.floor));
    return { x: i * step + (step - width) / 2, y: box.height - box.floor - high, width, height: high };
  });
}

/** The value nearest to a place across: what a pointer or a finger is at. */
export const nearestTo = (at: readonly SeaPoint[], x: number): SeaPoint => at.reduce((best, p) => (Math.abs(p.x - x) < Math.abs(best.x - x) ? p : best));

// ---------------------------------------------------------------- its colours, where CSS can't mix them

type Rgb = readonly [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;
const hexOf = (c: Rgb): string => `#${c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('')}`;
/** `a` over `b`, `much` of it (0 to 1). */
export const mixed = (a: string, b: string, much: number): string => {
  const [x, y] = [rgb(a), rgb(b)];
  return hexOf(x.map((v, i) => v * much + y[i]! * (1 - much)) as unknown as Rgb);
};

/** A coat a little clearer: over so much room a quiet colour would read as grey. */
function clear(hex: string, dark: boolean): string {
  const [r, g, b] = rgb(hex).map((x) => x / 255) as unknown as Rgb;
  const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
  const l = (hi + lo) / 2;
  const d = hi - lo;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const h = !d ? 0 : hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const s2 = Math.min(0.85, s * 1.35 + 0.03);
  const l2 = dark ? Math.max(0.5, Math.min(0.74, l)) : Math.max(0.68, l);
  const c = (1 - Math.abs(2 * l2 - 1)) * s2;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l2 - c / 2;
  const [p, q, t] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return hexOf([(p + m) * 255, (q + m) * 255, (t + m) * 255]);
}

export interface SeaColors {
  readonly water: string;
  readonly behind: string;
  readonly line: string;
  readonly bar: string;
  readonly newest: string;
}
/** The water of a coat on a card (sea.module.css says the same in CSS). */
export function seaColors(coat: { readonly body: string; readonly line: string }, card: string, dark: boolean): SeaColors {
  const own = clear(coat.body, dark);
  return { water: mixed(own, card, dark ? 0.38 : 0.52), behind: mixed(own, card, dark ? 0.19 : 0.26), line: coat.line, bar: mixed(own, card, dark ? 0.44 : 0.58), newest: dark ? mixed(own, card, 0.8) : own };
}
