import type { CreatureTint } from './palette.js';

/**
 * The animals (docs/sentinel-bots.md), as data: small whales and dolphins that swim past, seen from
 * the side, with small calm eyes that look where they are going and never at you. One hand drew them
 * all (a thin outline, flippers left open at the top, the curl where a smile begins); the silhouette,
 * the fin, the mouth and the markings are each one's own.
 */

/** The box they are drawn in, with room above for a tusk or a hat. */
export const CREATURE_BOX = { x: -2, y: -18, w: 118, h: 92 } as const;
export const LINE = 1.5;

export type Paint = 'body' | 'line' | 'mark' | 'belly' | 'tusk' | 'tuskLine' | 'pale';
export interface Shape {
  readonly d: string;
  readonly fill?: Paint;
  readonly stroke?: Paint;
  readonly width?: number;
  readonly opacity?: number;
}
export type Point = readonly [x: number, y: number];
/** A flipper: its edge as a line, open where it meets the body. */
export interface Flipper {
  readonly d: string;
  readonly pivot: Point;
}

export interface Rig {
  readonly label: string;
  /** Its own colour, when it is given none. */
  readonly tint: CreatureTint;
  /** How it holds itself: degrees, nose up below zero. */
  readonly tilt?: number;
  /** A small one: drawn at this size. */
  readonly size?: number;
  readonly body: string;
  /** The fin on its back. */
  readonly fin?: string;
  readonly tail?: { readonly d: string; readonly fold: string; readonly pivot: Point };
  readonly belly: string;
  /** On its coat, over the pale side, cut to its body. */
  readonly marks?: readonly Shape[];
  readonly mouth: string;
  /** Other thin lines of its face: a brow, a crease. */
  readonly creases?: string;
  /** Over everything but the near flipper. */
  readonly over?: readonly Shape[];
  readonly near: Flipper;
  readonly far: Flipper;
  readonly eye: Point;
  /** The other eye, at the edge of its face; none: seen fully from the side. */
  readonly farEye?: Point;
  /** Where a hat sits: the middle of its brim, how far it leans, its size. */
  readonly hat: readonly [x: number, y: number, lean: number, size: number];
}

const n = (v: number): number => Math.round(v * 100) / 100;
export function oval(x: number, y: number, rx: number, ry = rx, turn = 0): string {
  const a = (turn * Math.PI) / 180;
  const [dx, dy] = [n(Math.cos(a) * rx * 2), n(Math.sin(a) * rx * 2)];
  return `M${n(x - dx / 2)} ${n(y - dy / 2)}a${rx} ${ry} ${turn} 1 0 ${dx} ${dy}a${rx} ${ry} ${turn} 1 0 ${-dx} ${-dy}Z`;
}
const dots = (all: ReadonlyArray<readonly [number, number, number, number?, number?]>): string => all.map(([x, y, rx, ry, t]) => oval(x, y, rx, ry ?? rx, t ?? 0)).join('');

// ---------------------------------------------------------------- what they share

export const TAIL = {
  d: 'M20.5 43C16 38.5 9.6 37.4 6.2 33.3C3.9 30.5 3.1 27.8 3.4 26.1C3.6 25.1 4.7 25.2 5.8 25.4C10.2 26.1 15.7 24 19.7 27.3C21 23.3 25.7 22 28.6 19.2C29.8 18.2 31 18.6 31.5 20.6C32.6 25.8 31 31 27 34.3L36 40L27 52Z',
  fold: 'M26.2 33.2C27 34.3 28 35 29.2 35.5',
  pivot: [27, 40],
} as const;
/** From the tail along its back; to be followed by the head. */
const BACK = 'M27 34.3C31 36.7 36.6 34 41 29.2C47.5 21.6 49 13.5 59 8';
/** From under the chin back to the tail. */
const UNDER = 'C41 66.6 25 57 19.6 41.2Z';
const NEAR: Flipper = { d: 'M50 51.6C44.5 53.5 42 57 40.4 62C39.6 64.6 38.3 66.2 38.6 68C38.9 69.8 41 70.2 43.5 70.1C52.5 69.6 59.6 62 60 52.8', pivot: [55, 53] };
const FAR: Flipper = { d: 'M80.6 62C82.8 65.4 86 67.8 89.6 68.4C92.4 68.6 93 66.8 93.3 64C93.7 60.4 93 57.6 91.6 55.2', pivot: [87, 58] };
const LONG: Flipper = { d: 'M50 50.5C43 53.5 40.5 60 36.4 64.4C34.6 66.4 33.6 68.6 34.6 70.2C36.4 72.4 42 71 46 69.3C54 65.7 59.6 59 59.8 50.8', pivot: [55, 52] };
const LONG_FAR: Flipper = { d: 'M79.4 62.4C81.6 64.6 82.2 67.6 82.6 70C83 72.4 84.6 72.6 86.6 71.7C91.5 69.4 94 62 93.4 56.5', pivot: [87, 58] };
const PADDLE: Flipper = { d: 'M49.5 51C42.5 53 38.6 58.6 38 64.6C37.7 68.8 40.4 71.6 45 71.2C53.6 70.2 60.4 62.6 60.4 53', pivot: [55, 53] };
/** The pale side: under its smile, then low along its flank to the tail. */
const paleUnder = (smile: string, x: number, y: number): string => `M22 45C28 52.4 35 55.7 42 56.6C50 57.5 ${n(x - 13.5)} 55.5 ${n(x - 9.5)} ${n(y + 8.5)}C${n(x - 6.5)} ${n(y + 4.5)} ${n(x - 4.5)} ${n(y + 0.6)} ${x} ${y}${smile}L116 ${n(y - 3)}V80H12Z`;
const FLANK = 'M22 45C28 52.4 35 55.7 42 56.6C52 57.6 60 53 68 50.2C75 47.8 84 47 89 49C93 50.6 93.5 54 96 57L90 80H12Z';
const ROUND = `${BACK}C64.5 5 71.5 3.4 77.5 3.4C92.5 3.4 103.6 15 103.6 32.5C103.6 52.5 86 66.6 60 66.6${UNDER}`;
const WIDE = `${BACK}C64.5 5 71.5 3.4 77.5 3.4C91.5 3.4 102.9 14.5 103.2 29C103.3 33 104.4 35.5 103.8 39.5C102.6 48 92 58.5 79 63C73 65.4 67 66.6 60 66.6${UNDER}`;
const HAT = [79, 5.5, 5, 1] as const;

const smiles = {
  beluga: 'C74.5 44 77.5 44.9 81 44.6C86 44.2 88 42 92 42.1C96 42.3 97.5 44.2 101 44.2C102.6 44.1 103.5 42.6 103.8 40.6',
  broad: 'C79 46.5 92 45.2 103.6 39.4',
  sperm: 'C71 48.8 75 49.4 80 49C87 48.4 90.5 47 95.5 47.6C98.4 48 98.6 50.4 97.6 53.4',
  dolphin: 'C75.5 44.6 82 45.4 89 44C94.5 43 99.5 44 106 41.6',
  river: 'C75 45.4 81 46.2 88 44.8C96 43.2 104 43.6 111.5 40.8',
  blue: 'C80 49 94 48.6 108.5 42',
  deep: 'C75 47.5 85 49 93 45.2C98.5 42.5 102 38.5 105.4 33.5',
  blunt: 'C78 45 90 45.2 101.5 41',
  grey: 'C75.5 46.8 83 47.2 91 45C97 43.3 102 41.5 108 38',
  beaked: 'C76 45.6 83 45.2 90 43.6C96 42.2 101 43 105.5 39.6',
} as const;

const beluga: Rig = {
  label: 'Beluga', tint: 'sage',
  body: `${BACK}C64.5 5 71.5 3.4 77.5 3.4C91.5 3.4 102.7 13.6 102.7 28.5C102.7 31 102.4 32.2 102.6 33.6C103 35.6 104 37 103.8 39.6C103.5 42.8 102 43.8 101 44.4C98.5 52 90.5 58.5 79 63C73 65.4 67 66.6 60 66.6${UNDER}`,
  belly: paleUnder(smiles.beluga, 72.4, 42), mouth: `M72.4 42${smiles.beluga}`, creases: 'M83.5 35.2C86.5 33.6 90.5 33.3 94.3 34.9', near: NEAR, far: FAR, eye: [68.1, 35.5], farEye: [98, 33.6], hat: HAT,
};
const narwhal: Rig = {
  label: 'Narwhal', tint: 'lilac', body: ROUND, belly: FLANK, mouth: 'M76 39.2C78.5 42 84 42 86.6 39.2', near: NEAR, far: FAR, eye: [65, 35.5], farEye: [94.8, 34.2], hat: [66, 7.5, -12, 0.86],
  marks: [{ d: dots([[58, 15, 2.4, 1.7, -30], [66, 9.5, 1.7, 1.2], [52, 24, 2, 1.6], [47, 32, 1.5, 1.2], [61, 23, 1.3, 1], [38, 41, 1.9, 1.4], [46, 42, 1.3, 1], [71, 17, 1.2, 0.9]]), fill: 'mark' }],
  over: [{ d: 'M75.4 12.2C78 6 84.5 -.5 90.3 -4.8C91.8 -5.6 93.1 -4.6 92.8 -3C91 4 88.3 10.6 85.2 16C82.6 18.6 75.2 17.4 75.4 12.2Z', fill: 'tusk', stroke: 'tuskLine', width: LINE }, { d: 'M79 7.5L87.2 11.8M83.5 2.3L90 5.3', stroke: 'tuskLine', width: 1.1 }],
};
const orca: Rig = {
  label: 'Orca', tint: 'coal', body: WIDE, fin: 'M47.5 20C50.3 12 48.3 6 47 1C46 -2.8 46.6 -4 49.6 -4C56 -3.6 63 .2 68.5 5.5L62 18Z',
  belly: paleUnder(smiles.broad, 72.5, 42), mouth: `M72.5 42${smiles.broad}`, creases: 'M83.5 35.4C86.5 33.9 90 33.7 93.3 35', near: PADDLE, far: FAR, eye: [69.5, 34.8], farEye: [97.2, 32.6], hat: [83, 5, 8, 0.92],
  marks: [{ d: `${oval(57, 29, 7.8, 4.9, -6)}${oval(102.5, 25, 3, 5.5, 8)}M28.5 44.5C32 45 36.2 48.5 38.8 53.5C40.2 56.6 42 57.6 44 57L42 68L18 62C28 59 31.6 57 31 53.5C30.5 50.5 27.5 48.5 28.5 44.5Z`, fill: 'belly' }],
};
const humpback: Rig = {
  label: 'Humpback', tint: 'steel', body: WIDE, belly: paleUnder(smiles.broad, 72.5, 42), mouth: `M72.5 42${smiles.broad}`, near: LONG, far: LONG_FAR, eye: [68, 35.5], farEye: [98.6, 33.2], hat: HAT,
  fin: 'M40.5 32C43.5 28.5 43.8 25.5 43.6 23C43.5 21.5 44.7 21 45.8 21.7C48.5 23.4 50.5 25.5 51.5 28Z',
  marks: [{ d: 'M66 52C66.5 57 65.5 61.5 63.5 66M74 50C75 55 74.3 60 72 65M82.5 49.5C83.5 53.5 83 57.5 81 61.5M91 47.8C92 51 91.5 54 89.8 57', stroke: 'mark', width: 1.3 }, { d: dots([[72, 9, 1.3], [79, 7.3, 1.3], [86, 8.7, 1.3], [75.5, 13.5, 1], [83, 13.2, 1]]), fill: 'mark' }],
};
const sperm: Rig = {
  label: 'Sperm whale', tint: 'sand', body: 'M27 34.3C31 36.8 36.8 33.4 41 28C46 21.4 49.5 15.8 57 13.2C66 10.4 76 9.2 84 9.2C98 9.2 105.2 16.5 105.4 36C105.5 41 105.2 46 103.4 49.4C101.6 52.4 99 51.6 97.6 53.4C93 59.5 84 63.4 75 65.4C70 66.4 65 66.8 60 66.8C41 66.8 25 57 19.6 41.2Z',
  belly: paleUnder(smiles.sperm, 68.6, 46.6), mouth: `M68.6 46.6${smiles.sperm}`, near: NEAR, far: { d: FAR.d, pivot: FAR.pivot }, eye: [65, 40.5], hat: [82, 10.8, 0, 1.06],
  marks: [{ d: 'M95.5 17C98.5 20 100 24 100.5 28.5M90.5 15.5C92 16.2 93 17 94 18', stroke: 'mark', width: 1.3 }, { d: 'M43 40L51 42.5M41 45L47 47', stroke: 'mark', width: 1.3 }],
};
const DOLPHIN_BODY = `${BACK}C64.5 5.6 70.5 4.6 76 4.6C90 5 99.8 14.6 101.2 30.5C101.5 33 103 34.6 105 36C107.6 38 108.4 42 106.6 45C104.4 48.6 99.8 49.2 96 51.6C90 57.5 80 62.4 73.5 64.4C69 65.9 65 66.6 60 66.6${UNDER}`;
const DOLPHIN_FIN = 'M46.5 22C49 14.5 47.6 9 46 4.5C44.8 1 45.6 -.2 48.6 0C55 .6 61.5 3.6 67 8.5L62 20Z';
const bottlenose: Rig = {
  label: 'Bottlenose dolphin', tint: 'lagoon', body: DOLPHIN_BODY, fin: DOLPHIN_FIN, belly: paleUnder(smiles.dolphin, 72.5, 41.6), mouth: `M72.5 41.6${smiles.dolphin}`, creases: 'M84.5 34.4C87.5 32.9 90.5 32.7 93 33.6', near: NEAR, far: FAR, eye: [70, 35.5], farEye: [96.6, 32.8], hat: [80, 6.8, 9, 0.92],
};
const spotted: Rig = {
  ...bottlenose, label: 'Spotted dolphin', tint: 'navy',
  marks: [{ d: dots([[56, 16, 1.7], [63, 11, 1.3], [51, 25, 1.5], [59, 24, 1.9], [66, 18, 1.5], [44, 33, 1.3], [52, 34, 1.7], [60, 32, 1.2], [73, 12, 1.3], [37, 41, 1.2], [45, 42, 1.4], [80, 17, 1.1], [54, 43, 1.2], [74, 22, 1.1]]), fill: 'belly', opacity: 0.62 }],
};
const river: Rig = {
  label: 'River dolphin', tint: 'rose', tilt: -4, body: `${BACK}C64 5.6 70 4.8 75.5 4.8C89 5 97.5 13.5 99 27.5C99.4 31.5 101 33.5 104 34.5C108 35.7 113.5 36.2 114.5 39.4C115.2 43 110.5 44.6 106 45.3C101 46.2 98.5 48.5 95.5 52C90 58 80 62.6 73.5 64.5C69 65.9 65 66.6 60 66.6${UNDER}`,
  fin: 'M43 27C46.5 21.5 51 16 58 11.5L64 14L54 26Z', belly: paleUnder(smiles.river, 72, 42.2), mouth: `M72 42.2${smiles.river}`, near: PADDLE, far: FAR, eye: [70, 34.5], farEye: [94.5, 31.8], hat: [79, 7, 8, 0.92], creases: 'M83 34.8C86 33 89.5 33 92 34',
};
const blue: Rig = {
  label: 'Blue whale', tint: 'navy', body: 'M25 38.5C30 40.5 36 38.5 41.5 34C50 27 57 19.5 68 16C74 14.2 80 13.5 86 13.8C101 14.5 110 24.5 109.6 37C109.3 47 103 54.5 93 59.5C83 64.7 72 67.2 59 67.2C39 67.2 22.5 59 17 45Z',
  tail: { d: 'M18 47.5C13.5 43 7 42 3.6 37.8C1.3 35 .5 32.3 .8 30.6C1 29.6 2.1 29.7 3.2 29.9C7.6 30.6 13.1 28.5 17.1 31.8C18.4 27.8 23.1 26.5 26 23.7C27.2 22.7 28.4 23.1 28.9 25.1C30 30.3 28.6 35.3 25 38.5L34 45L25 57Z', fold: 'M24.2 37.4C25 38.5 26 39.2 27.2 39.7', pivot: [25, 45] },
  fin: 'M43 34C46 31.5 47 29 47.2 26.8C47.4 25.6 48.6 25.3 49.5 26C51.3 27.4 52.3 29 52.5 30.8Z', belly: paleUnder(smiles.blue, 73, 46), mouth: `M73 46${smiles.blue}`, near: { d: 'M50 54C44.5 56 42 59 40.4 63.5C39.6 66 38.6 67.3 38.9 69C39.3 70.7 41.3 71 43.8 70.8C52.5 70.2 59.6 63.5 60 55', pivot: [55, 55] }, far: { d: 'M82 63.5C84.2 66.4 87 68.5 90.6 69C93.4 69.2 94 67.5 94.3 64.8C94.6 62 94.2 60 93 58', pivot: [88, 61] },
  eye: [69, 39.8], farEye: [104, 36], hat: [86, 15.5, 5, 1],
  marks: [{ d: 'M64 56C64.3 60 63.5 64 62 67.5M71.5 54.5C72.3 58.5 71.7 62.5 70 66.5M79.5 53.5C80.5 57 80 60.5 78.3 64M87.5 52C88.5 55 88.2 58 86.6 61.5M95.5 49.3C96.3 52 96 54.5 94.6 57', stroke: 'mark', width: 1.3 }, { d: dots([[60, 28, 2.6, 1.5, -30], [72, 21, 2.2, 1.3, -12], [52, 38, 2.2, 1.4, -34], [96, 22, 2, 1.2, 24], [84, 18.5, 1.6, 1]]), fill: 'belly', opacity: 0.4 }],
};
const vaquita: Rig = {
  label: 'Vaquita', tint: 'mist', size: 0.88, tilt: -6, body: ROUND, fin: 'M49 20C52.5 11 54 3 56.5 -4.5C57.3 -7 59.3 -7.3 60.8 -5.2C64 -.7 68 3 73.5 6L63 18Z', belly: FLANK, mouth: 'M80.5 40C83.5 42.8 90 42.6 93.5 39.3', near: NEAR, far: FAR, eye: [70, 34.5], farEye: [97.5, 33], hat: [82, 5, 8, 0.9],
  marks: [{ d: `${oval(69.5, 34.5, 6, 6.4, 10)}${oval(98.5, 33, 4, 5.8, 6)}`, fill: 'mark' }],
};
const bowhead: Rig = {
  label: 'Bowhead', tint: 'coal', body: `${BACK}C66 3.5 72 .8 78.5 2.4C84 3.8 86 9 91 12.5C98 17.5 105.4 22 106 33C106.8 46.5 98.5 57 86 62C78 65.3 69 66.6 60 66.6${UNDER}`,
  belly: 'M80 80C79 66 80 58 85 53.5C91 49 99 48.5 112 44V80Z', mouth: `M70 40${smiles.deep}`, near: PADDLE, far: FAR, eye: [66.5, 34.5], hat: [75, 3.6, -4, 0.9],
  marks: [{ d: dots([[87.5, 58, 1.2], [92.5, 54.5, 1.2], [97.5, 51.5, 1.1]]), fill: 'mark' }, { d: 'M77 10C80 11.5 82.5 13.5 85 16.5', stroke: 'line', width: 1.2 }],
};
const right: Rig = {
  label: 'Right whale', tint: 'plum', body: `${BACK}C64.5 5 71.5 3.4 77.5 3.4C92.5 3.4 105 14 105.8 31.5C106.3 47.5 98 57.3 86 62C78 65.3 69 66.6 60 66.6${UNDER}`,
  belly: FLANK, mouth: `M70 40${smiles.deep}`, near: PADDLE, far: FAR, eye: [66.5, 34.5], hat: [72, 5, -6, 0.94],
  over: [{ d: 'M80 5.5C79.5 2.5 82.5 .8 84.8 2.2C86.5 -.5 90.3 .3 91 3C93.8 1.8 96.6 3.8 96.3 6.6C99.3 6.5 101 9.5 99.6 12C101.5 14 100.3 17 97.7 17C93.5 11 87.5 7.3 80 5.5Z', fill: 'pale', stroke: 'line', width: 1.2 }],
  marks: [{ d: `${oval(66.5, 27, 3.4, 1.5, -8)}${oval(92, 43.5, 2.2, 1.2, -10)}${oval(86, 46.2, 1.5, 1)}`, fill: 'pale' }],
};
const pilot: Rig = {
  label: 'Pilot whale', tint: 'plum', body: `${BACK}C63 5.5 67 5.5 71 4C76 2 82 1.6 88 3C101 6.3 106.5 17 105.4 27.5C104.9 32 102.8 34.5 102.9 37.5C103 40 102.5 42 101 44C97.5 52.5 90 58.8 79 63C73 65.4 67 66.6 60 66.6${UNDER}`,
  fin: 'M46 24C49 17.5 46.5 13 42 10.5C39.8 9.2 40.3 7.3 42.8 7.1C52 6.4 60 7.5 67 12L62 24Z', belly: 'M22 47C30 55 40 59 52 59.5C62 60 68 56 74 53C80 50.5 86 51 88 54L84 80H12Z', mouth: `M74 42.5${smiles.blunt.replace('78 45 90 45.2', '79 45.6 91 45.6')}`, near: LONG, far: FAR, eye: [69.5, 36], farEye: [98.8, 35], hat: [86, 3.6, 7, 1],
};
const commerson: Rig = {
  label: 'Commerson’s dolphin', tint: 'coal', size: 0.92, tilt: 5, body: ROUND, fin: 'M46 24C49.5 17 50 11 51 7C51.7 4.2 54 3.7 56.5 4.8C61.5 7 65.5 11 67.5 16.5L62 24Z', belly: 'M0 0Z', mouth: 'M78 40C81 42.8 88 42.8 91.5 39.5', near: PADDLE, far: FAR, eye: [69.5, 34], farEye: [97, 32.5], hat: [82, 5, 8, 0.92],
  marks: [{ d: 'M34 26C42 22 52 26 57 32C61 38 60 47 56.5 53C62 57 69 54.5 74 51.5C81 47.5 89 48.5 93 53L88 82H24C30 64 24 54 22 44C28 40 33 34 34 26Z', fill: 'belly' }, { d: 'M58 68C61 61.5 71 60 77 63L72 72H56Z', fill: 'body' }],
};
const hourglass: Rig = {
  label: 'Hourglass dolphin', tint: 'navy', tilt: 3, body: DOLPHIN_BODY, fin: 'M46.5 22C49 13.5 46 7 41.5 2.5C39.6 .5 40.6 -1.4 43.3 -1.1C53 0 61.5 3.6 67 8.5L62 20Z', belly: paleUnder(smiles.dolphin, 72.5, 41.6), mouth: `M72.5 41.6${smiles.dolphin}`, near: NEAR, far: FAR, eye: [70, 35.5], farEye: [96.6, 32.8], hat: [80, 6.8, 9, 0.92],
  marks: [{ d: 'M20 40C30 46 38 44.5 46 40C52 36.5 56 33.5 61 34C64 26 74 22 84 25C92 27.5 97 26 104 22V31C96 32 90 33.5 84 31C77 28.5 71 31 66.5 37C62 43 56 41.5 50 45.5C41 51.5 31 52 22 47Z', fill: 'belly' }],
};
const risso: Rig = {
  label: 'Risso’s dolphin', tint: 'mist', body: `${BACK}C64 5 70 4 76.5 4C91 4 101.6 11 103.2 25C104 32 104.2 38 102.6 42.5C99.5 51.5 91 58.5 79 63C73 65.4 67 66.6 60 66.6${UNDER}`,
  fin: 'M47 22C50 11.5 45.5 1.5 39.5 -5C37.6 -7.3 38.8 -9.3 41.6 -8.7C52.5 -6 62 .5 68 9L62 20Z', belly: paleUnder(smiles.blunt, 72.5, 41.8), mouth: `M72.5 41.8${smiles.blunt}`, near: LONG, far: FAR, eye: [69, 35.5], farEye: [98.2, 33.5], hat: [83, 5.2, 7, 0.94],
  marks: [{ d: 'M54 22L63 17M56 27L62.5 23.5M73 10L82 14.5M75.5 15.5L81 18.5M43 36L50 33M48 42L56 38M88 12L92 19', stroke: 'belly', width: 1.3 }],
};
const grey: Rig = {
  label: 'Grey whale', tint: 'moss', body: 'M27 34.3C31 36.7 36.6 34.6 41 30.5C44 27.6 45 26 47 26C48.5 26 48.5 22.5 50.5 22.3C52.5 22 52.5 18.3 55 18C58 14 63 10.5 69 9C78 6.8 87 9 94 15.5C101 22 108.5 31 109.5 39C110.2 44.5 107 48.5 102 51C96 56.5 88.5 61 79 63.5C73 65.6 67 66.6 60 66.6C41 66.6 25 57 19.6 41.2Z',
  belly: FLANK, mouth: `M72 43${smiles.grey}`, near: PADDLE, far: FAR, eye: [68, 36.5], hat: [76, 9.5, 2, 0.9],
  marks: [{ d: dots([[62, 18, 2.2, 1.6], [66, 23, 1.4], [57, 26, 1.7, 1.3], [73, 14, 1.3], [90, 19.5, 1.9, 1.4], [95, 25, 1.5], [86, 25.5, 1.2], [48, 36, 1.7, 1.2], [54, 41, 1.2], [40, 43, 1.5, 1.1], [101, 32, 1.5, 1.2], [81, 18, 1.1]]), fill: 'belly', opacity: 0.78 }, { d: 'M76 54C77 57.5 76.5 61 74.5 64.5M83 52.5C84.2 56 83.8 59 82 62', stroke: 'mark', width: 1.3 }],
};
const beaked: Rig = {
  label: 'Beaked whale', tint: 'clay', tilt: 4, body: `${BACK}C64 5.5 70 4.5 75.5 4.8C88 5.5 95.5 13.5 98.5 24.5C100 30 103.5 32.5 106 35.5C108.3 38.5 107.5 42 104 43.5C100.5 45 98 48 95.5 52C90 58 80 62.6 73.5 64.5C69 65.9 65 66.6 60 66.6${UNDER}`,
  fin: 'M37.5 34C41 30 41.5 26 40.8 22.5C40.5 20.8 42 20 43.6 20.9C48 23.3 51 26 52.5 29.5Z', belly: paleUnder(smiles.beaked, 73, 42.6), mouth: `M73 42.6${smiles.beaked}`, near: NEAR, far: FAR, eye: [69.5, 35], farEye: [94.5, 31.5], hat: [79, 6.8, 9, 0.92],
  marks: [{ d: 'M116 20C104 22 92 22 84 27C78 30.5 75.5 36 73 42.6C80 46.5 96 44 106 39L116 38Z', fill: 'belly', opacity: 0.65 }],
};
const calf: Rig = {
  label: 'Little calf', tint: 'butter', size: 0.84, tilt: -9, body: 'M31 41C35 43 39 40.5 42 36C47.5 27.5 48 14 58 7.5C64 3.7 71 2.5 77.5 2.5C93.5 2.5 105 14 105 31.5C105 51.5 87.5 66.6 64 66.6C46 66.6 31.5 60 26 48Z',
  tail: { d: 'M26.5 50C22.5 46.5 17 46 14 42.5C12 40.2 11.4 38 11.6 36.5C11.8 35.7 12.7 35.7 13.7 35.9C17.4 36.5 22 34.7 25.4 37.5C26.5 34.2 30.4 33 32.9 30.7C33.9 29.8 34.9 30.2 35.3 31.9C36.2 36.2 35 38.8 31 41L40 46L33 57Z', fold: 'M30.3 40.2C31 41.2 31.9 41.7 33 42', pivot: [32, 47] },
  belly: 'M27 50C34 57 42 59.5 50 59.5C60 59.5 66 54.5 74 52C82 49.5 91 50 95.5 55L90 80H16Z', mouth: 'M79 44.5C81.5 47 86.5 47 89 44.5', near: { d: 'M54 55C49.5 56.5 47.3 59.3 46 63.3C45.3 65.3 44.3 66.6 44.6 68.1C44.9 69.6 46.6 69.9 48.7 69.8C56 69.3 61.8 63.5 62.3 56', pivot: [58, 57] }, far: FAR, eye: [68.5, 40.5], farEye: [97.5, 39], hat: [80, 4.5, 5, 1.1],
};

export const RIGS = { beluga, narwhal, orca, humpback, sperm, bottlenose, blue, river, vaquita, bowhead, right, pilot, commerson, hourglass, risso, grey, spotted, beaked, calf } as const satisfies Readonly<Record<string, Rig>>;
export type Species = keyof typeof RIGS;
export const SPECIES = Object.keys(RIGS) as readonly Species[];
/** Each one's own colour, before anyone picks another. */
export const SPECIES_TINT = Object.fromEntries(SPECIES.map((k) => [k, RIGS[k].tint])) as Readonly<Record<Species, CreatureTint>>;
export const SPECIES_LABEL = Object.fromEntries(SPECIES.map((k) => [k, RIGS[k].label])) as Readonly<Record<Species, string>>;
