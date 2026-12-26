import { MOODS, coatOf, draw, lookOf } from '../../../src/shared/creature';
import { type SeaColors, seaBars, seaColors, seaShape } from '../../../src/shared/sea-chart';
import type { WidgetTileView } from './link/protocol';

/**
 * What the Home screen widgets paint (docs/sentinel-bots.md, How a widget looks): the same water and
 * the same whale as on the board, worked out here with the shared drawing code as plain shapes, so
 * the native side (modules/home-widgets, TileRender.kt) only fills and strokes them. A whale is kept
 * once for each look, in light and in dark. Pure: tested, and looked at without a phone.
 */

/** A shape: its path, how it is filled and stroked, where it goes (an affine a b c d e f), and whether it stays inside the body. */
export interface Op {
  readonly d: string;
  readonly f?: string;
  readonly s?: string;
  readonly w?: number;
  readonly o?: number;
  readonly m: Matrix;
  readonly c?: true;
}
export type Matrix = readonly [number, number, number, number, number, number];
export interface Whale {
  /** The box it is drawn in: left, top, width, height. */
  readonly box: readonly [number, number, number, number];
  readonly body: { readonly d: string; readonly m: Matrix };
  readonly ops: readonly Op[];
}
/** A widget's water in one size, in dp; or its bars and the floor they stand on. */
export interface Scene {
  readonly w: number;
  readonly h: number;
  /** The two surfaces, open: the water is what is under them (closed where they are painted, so nothing is sent twice). */
  readonly behind?: string;
  readonly line?: string;
  /** The whale: its left and its waterline (its bottom, a little under water), its width, its tilt. */
  readonly whale?: readonly [x: number, bottom: number, size: number, tilt: number];
  readonly bars?: ReadonlyArray<readonly [x: number, y: number, w: number, h: number]>;
  readonly floor?: number;
}
export interface Drawn {
  readonly tiles: ReadonlyArray<WidgetTileView & { readonly scenes?: Readonly<Record<SizeName, Scene>>; readonly look?: string }>;
  /** By look: its colours and itself, light and dark. */
  readonly looks: Readonly<Record<string, { readonly light: Look; readonly dark: Look }>>;
}
interface Look {
  readonly colors: SeaColors;
  readonly whale: Whale;
}

/** The sizes a widget comes in (TileRender.kt), in dp. The picture is stretched a little to the launcher's real ones. */
export const SIZES = { small: [160, 160], wide: [320, 150], large: [320, 320] } as const;
export type SizeName = keyof typeof SIZES;
const CARD = { light: '#FFFFFF', dark: '#2A2A2E' } as const;

const times = (p: Matrix, q: Matrix): Matrix => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3], p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]];
const SAME: Matrix = [1, 0, 0, 1, 0, 0];
/** An SVG transform (translate, rotate, scale: what the drawings use) as a matrix. */
export function matrixOf(transform: string | undefined): Matrix {
  let m = SAME;
  for (const [, name, args] of (transform ?? '').matchAll(/(translate|rotate|scale)\(([^)]*)\)/g)) {
    const [a = 0, b] = args!.split(/[\s,]+/).filter(Boolean).map(Number);
    const r = (a * Math.PI) / 180;
    m = times(m, name === 'translate' ? [1, 0, 0, 1, a, b ?? 0] : name === 'scale' ? [a, 0, 0, b ?? a, 0, 0] : [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]);
  }
  return m.map((x) => Math.round(x * 1e4) / 1e4) as unknown as Matrix;
}

function whaleOf(bot: NonNullable<WidgetTileView['bot']>, dark: boolean): Look {
  const look = lookOf(bot);
  const picture = draw(look, MOODS.find((x) => x === bot.mood) ?? 'idle', dark, false);
  const pose = matrixOf(picture.pose);
  const ops = picture.layers.flatMap((l) => {
    const m = times(pose, matrixOf(l.place));
    return l.strokes.map((s): Op => ({ d: s.d, ...(s.fill && s.fill !== 'none' ? { f: s.fill } : {}), ...(s.stroke ? { s: s.stroke, w: s.width ?? 1 } : {}), ...(s.opacity ? { o: s.opacity } : {}), m, ...(l.cut ? { c: true as const } : {}) }));
  });
  return { colors: seaColors(coatOf(look.tint, dark), CARD[dark ? 'dark' : 'light'], dark), whale: { box: picture.whole.split(' ').map(Number) as unknown as Whale['box'], body: { d: picture.outline, m: pose }, ops } };
}

/** Where the words end, from the top (TileRender.kt lays them out), and how large the whale is. */
const LAID: Readonly<Record<SizeName, { readonly top: number; readonly whale: number; readonly left: number; readonly points: number }>> = {
  small: { top: 94, whale: 46, left: 0, points: 14 },
  wide: { top: 50, whale: 62, left: 0.54, points: 24 },
  large: { top: 150, whale: 96, left: 0, points: 30 },
};

export function sceneOf(t: WidgetTileView, size: SizeName): Scene | undefined {
  const [w, h] = SIZES[size];
  const { top, whale, left, points } = LAID[size];
  const swims = t.bot !== undefined;
  const right = swims ? whale * 0.62 + 8 : 12;
  const from = (sea: ReturnType<typeof seaShape>): Scene => ({ w, h, behind: sea.back.replace(/V[^V]*Z$/, ''), line: sea.line, ...(swims ? { whale: [Math.round(sea.last.x - whale / 2), Math.round(sea.last.y + whale * 0.17), whale, Math.round(sea.tilt)] as const } : {}) });
  if (t.share !== undefined) {
    const level = h * (0.09 + Math.max(0, Math.min(1.1, t.share)) * 0.5);
    return from(seaShape([1, 1], { width: w, height: h, top: h - level, floor: 0, right: right + (size === 'small' ? 0 : 40) }));
  }
  if (!t.points || t.points.length < 2) return undefined;
  if (t.bars) {
    const bars = seaBars(t.points.slice(-Math.floor(w / 16)), { width: w - 24, height: h, top: top + (size === 'wide' ? 30 : 6), floor: 16, right: 0 });
    return { w, h, bars: bars.map((b) => [Math.round((b.x + 12) * 10) / 10, Math.round(b.y), Math.round(b.width * 10) / 10, Math.round(b.height)] as const), floor: 16 };
  }
  return from(seaShape(t.points.slice(-points), { width: w, height: h, top, left: left * w, floor: Math.round(h * 0.13), right }));
}

/** Everything the widgets need to paint, with each look once. */
export function drawnFor(tiles: readonly WidgetTileView[]): Drawn {
  const looks: Record<string, { light: Look; dark: Look }> = {};
  const out = tiles.map((t) => {
    const small = sceneOf(t, 'small');
    if (!t.bot) return small ? { ...t, scenes: { small, wide: sceneOf(t, 'wide')!, large: sceneOf(t, 'large')! } } : t;
    const look = [t.bot.species, t.bot.tint, t.bot.wears ?? '', t.bot.mood].join(' ');
    looks[look] ??= { light: whaleOf(t.bot, false), dark: whaleOf(t.bot, true) };
    return { ...t, look, ...(small ? { scenes: { small, wide: sceneOf(t, 'wide')!, large: sceneOf(t, 'large')! } } : {}) };
  });
  return { tiles: out, looks };
}
