import { type Coat, CREATURE_TINTS, type CreatureTint, coatOf } from './palette.js';
import { CREATURE_BOX, LINE, type Paint, type Point, RIGS, type Rig, SPECIES, type Shape, type Species, TAIL, oval } from './rigs.js';
import { WEARS, type Wears, wornShapes } from './wears.js';

/**
 * One character as a list of layers to draw, from back to front (docs/sentinel-bots.md): the desktop
 * app turns them into SVG and the phone into react-native-svg, so both show the same animal. How a
 * layer moves is each screen's own (`moves`, and the point it turns around).
 */

/** What a sentinel is up to, as its character shows it. */
export const MOODS = ['idle', 'working', 'asking', 'happy', 'sorry', 'asleep'] as const;
export type Mood = (typeof MOODS)[number];

export interface Look {
  readonly species: Species;
  readonly tint: CreatureTint;
  readonly wears?: Wears | undefined;
}
/** One path, in its colours. */
export interface Stroke {
  readonly d: string;
  readonly fill?: string;
  readonly stroke?: string;
  readonly width?: number;
  readonly opacity?: number;
  /** An open eye: it blinks around this point. */
  readonly eye?: Point;
}
export interface Layer {
  readonly key: string;
  readonly moves?: 'tail' | 'near' | 'far' | 'eyes';
  readonly pivot?: Point;
  /** Cut to the body's silhouette. */
  readonly cut?: true;
  /** Put in place: moved, turned and sized (an SVG transform). */
  readonly place?: string;
  readonly strokes: readonly Stroke[];
}
export interface Picture {
  readonly outline: string;
  readonly layers: readonly Layer[];
  /** How the whole animal is held (an SVG transform). */
  readonly pose: string;
  /** The whole of it, and its face close up, as SVG view boxes. */
  readonly whole: string;
  readonly face: string;
  /** Its coat, for what is drawn in its colour elsewhere (a line on a tile, the bubbles it breathes). */
  readonly coat: Coat;
}

const known = <T extends string>(all: readonly T[], v: string | undefined, none: T): T => all.find((x) => x === v) ?? none;
/** A look as it may come from a newer Beluga: what isn't known here is drawn plainer. */
export function lookOf(v: { readonly species: string; readonly tint?: string | undefined; readonly wears?: string | undefined }): Required<Look> {
  const species = known(SPECIES, v.species, 'beluga');
  return { species, tint: known(CREATURE_TINTS, v.tint, RIGS[species].tint), wears: known(WEARS, v.wears, 'nothing') };
}

/** The same on every coat. */
const IVORY = { light: { tusk: '#efd9b6', tuskLine: '#c1a37c', pale: '#ebe6da' }, dark: { tusk: '#ead2ab', tuskLine: '#a3865f', pale: '#e2dccf' } } as const;

/** `small`: seen at the size of a letter, its eyes and lines are drawn a little bolder. */
export function draw(look: Look, mood: Mood, dark: boolean, small = false): Picture {
  const { species, tint, wears } = lookOf(look);
  const rig: Rig = RIGS[species];
  const coat = coatOf(tint, dark);
  const colours: Readonly<Record<Paint, string>> = { ...coat, ...IVORY[dark ? 'dark' : 'light'] };
  const width = LINE * (small ? 1.25 : 1);
  const paint = (s: Shape): Stroke => ({ d: s.d, ...(s.fill ? { fill: colours[s.fill] } : {}), ...(s.stroke ? { stroke: colours[s.stroke], width: s.width ?? width } : {}), ...(s.opacity ? { opacity: s.opacity } : {}) });
  const line = (d: string, w = width, opacity?: number): Stroke => ({ d, stroke: coat.line, width: w, ...(opacity ? { opacity } : {}) });
  const tail = rig.tail ?? TAIL;
  const flipper = (at: 'near' | 'far'): Layer => ({ key: at, moves: at, pivot: rig[at].pivot, strokes: [{ d: rig[at].d, fill: coat.body }, line(rig[at].d)] });
  const worn = wornShapes(wears, rig);
  const [hx, hy, lean, size] = rig.hat;
  const [cx, cy] = [CREATURE_BOX.x + CREATURE_BOX.w / 2, 36];
  return {
    outline: rig.body,
    layers: [
      flipper('far'),
      // One silhouette: every outline first and then every fill, so no line shows where they meet.
      { key: 'tail-line', moves: 'tail', pivot: tail.pivot, strokes: [line(tail.d, width * 2)] },
      { key: 'skin-line', strokes: [...(rig.fin ? [line(rig.fin, width * 2)] : []), line(rig.body, width * 2)] },
      { key: 'tail', moves: 'tail', pivot: tail.pivot, strokes: [{ d: tail.d, fill: coat.body }] },
      { key: 'skin', strokes: [...(rig.fin ? [{ d: rig.fin, fill: coat.body }] : []), { d: rig.body, fill: coat.body }, line(tail.fold)] },
      { key: 'coat', cut: true, strokes: [{ d: rig.belly, fill: coat.belly }, ...(rig.marks ?? []).map(paint)] },
      { key: 'mouth', strokes: [...(rig.creases ? [line(rig.creases, 1.1, 0.55)] : []), line(rig.mouth)] },
      ...(rig.over ? [{ key: 'over', strokes: rig.over.map(paint) }] : []),
      ...eyes(rig, coat, mood, small),
      flipper('near'),
      ...(worn.shapes ? [{ key: 'wears', strokes: worn.shapes }] : []),
      ...(worn.onHead ? [{ key: 'hat', place: `translate(${hx} ${hy}) rotate(${lean}) scale(${size})`, strokes: worn.onHead }] : []),
    ],
    pose: `translate(${cx} ${cy}) rotate(${rig.tilt ?? 0}) scale(${rig.size ?? 1}) translate(${-cx} ${-cy})`,
    whole: `${CREATURE_BOX.x} ${CREATURE_BOX.y} ${CREATURE_BOX.w} ${CREATURE_BOX.h}`,
    // Its head, with room for what is on it.
    face: worn.onHead ? '42 -16 72 72' : rig.over || rig.fin ? '44 -8 68 68' : '46 -2 64 64',
    coat,
  };
}

const EYE = { rx: 2.5, ry: 3 } as const;

function eyes(rig: Rig, coat: Coat, mood: Mood, small: boolean): Layer[] {
  const bold = small ? 1.3 : 1;
  const eye = ([x, y]: Point, near: boolean): Stroke[] => {
    // The far one is seen from the side.
    const rx = EYE.rx * bold * (near ? 1 : 0.7);
    const ry = EYE.ry * bold * (near ? 1 : 0.86);
    if (mood === 'asleep' || mood === 'happy') {
      const bend = (mood === 'asleep' ? 2.6 : -3.4) * bold;
      return [{ d: `M${x - rx * 1.35} ${y - bend * 0.3}Q${x} ${y + bend} ${x + rx * 1.35} ${y - bend * 0.3}`, stroke: coat.ink, width: 1.7 * bold }];
    }
    const k = mood === 'asking' ? 1.18 : 1;
    return [
      { d: oval(x, y, rx * k, ry * k), fill: coat.ink, eye: [x, y] },
      ...(mood === 'sorry' ? [{ d: near ? `M${x - 3.6} ${y - 3.6}L${x + 3.2} ${y - 6.6}` : `M${x - 2.4} ${y - 6}L${x + 2.2} ${y - 3.6}`, stroke: coat.ink, width: 1.4 * bold }] : []),
    ];
  };
  return [{ key: 'eyes', moves: 'eyes', strokes: [...eye(rig.eye, true), ...(rig.farEye ? eye(rig.farEye, false) : [])] }];
}
