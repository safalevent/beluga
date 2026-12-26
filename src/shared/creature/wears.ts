import type { Rig } from './rigs.js';
import { oval } from './rigs.js';

/**
 * The one small thing a character may have on (docs/sentinel-bots.md), for its job or for fun. Drawn
 * once for all of them: a hat sits where the animal's head is (Rig.hat), glasses and headphones go by
 * its eyes. Cloth has its own few colours, the same on every coat and on both themes.
 */
export const WEARS = ['nothing', 'beanie', 'hardhat', 'captain', 'headphones', 'glasses', 'sprout', 'beret', 'nightcap', 'propeller', 'goggles'] as const;
export type Wears = (typeof WEARS)[number];
export const WEARS_LABEL: Readonly<Record<Wears, string>> = {
  nothing: 'Nothing', beanie: 'Beanie', hardhat: 'Hard hat', captain: 'Captain’s cap', headphones: 'Headphones', glasses: 'Glasses', sprout: 'Sprout', beret: 'Beret', nightcap: 'Nightcap', propeller: 'Propeller cap', goggles: 'Diving goggles',
};

/** What suits a job, by the words it is told in; none: it says nothing about clothes. */
const FITS: ReadonlyArray<readonly [Wears, RegExp]> = [
  ['nightcap', /\b(nightly|every night|overnight|midnight)\b/i],
  ['hardhat', /\b(build|tests?|ci|compile|broken?|broke|fix(es)?|repair)\b/i],
  ['headphones', /\b(uptime|stops? answering|down|webhook|listen|ping|pushes)\b/i],
  ['captain', /\b(deploys?|ship|release|merge|launch)/i],
  ['glasses', /\b(brief|read|review|notes?|report|digest|sum up|summar\w*|docs?|news|research)\b/i],
  ['goggles', /\b(web|crawl|search|scrape|errors?|sentry|logs?|bugs?)\b/i],
  ['propeller', /\b(files?|folder|downloads?|screenshots?|battery|disk)\b/i],
  ['sprout', /\b(clean|tidy|updates?|dependenc\w+|packages?)\b/i],
  ['beret', /\b(design|images?|pictures?|figma|blog|posts?|draw)\b/i],
];
export const wearsFor = (job: string): Wears | undefined => FITS.find(([, words]) => words.test(job))?.[0];

export interface Cloth {
  readonly d: string;
  readonly fill?: string;
  readonly stroke?: string;
  readonly width?: number;
}
export interface Worn {
  /** In the hat's own box: its brim's middle at 0 0, 34 wide. */
  readonly onHead?: readonly Cloth[];
  /** In the animal's box. */
  readonly shapes?: readonly Cloth[];
}

const C = {
  wool: '#dba853', woolLine: '#a67a30', woolPale: '#ecca89', red: '#cf7f6c', redLine: '#97503f', redPale: '#eebfb0', navy: '#5d7295', navyLine: '#3b4b68', navyPale: '#c3cfdf', leaf: '#93b483', leafLine: '#5d7d4d', leafPale: '#c2d6b2', yellow: '#ecc765', yellowLine: '#b18f35', yellowPale: '#f7e2a5', white: '#fbf9f2', dark: '#3a4250', grey: '#8f9aa6', brass: '#b8893a',
} as const;
const LINE = 1.4;

const HATS: Readonly<Partial<Record<Wears, readonly Cloth[]>>> = {
  beanie: [
    { d: oval(-0.5, -18.5, 3.9), fill: C.woolPale, stroke: C.woolLine, width: LINE },
    { d: 'M-15.5 0C-16.5 -10.5 -10 -16 0 -16C10 -16 16.5 -10.5 15.5 0Z', fill: C.wool, stroke: C.woolLine, width: LINE },
    { d: 'M-7 -14C-8.5 -9.5 -8.5 -7 -8 -4M0 -15V-4.5M7 -14C8.5 -9.5 8.5 -7 8 -4', stroke: C.woolLine, width: 0.9 },
    { d: 'M-17.5 -3C-18 -5 -16.3 -6 -13.8 -5.5C-6 -3.8 6 -3.8 13.8 -5.5C16.3 -6 18 -5 17.5 -3L17 1.5C17 3.7 15.3 4.2 13.3 3.8C5 2.2 -5 2.2 -13.3 3.8C-15.3 4.2 -17 3.7 -17 1.5Z', fill: C.woolPale, stroke: C.woolLine, width: LINE },
  ],
  hardhat: [
    { d: 'M-14.5 1C-15 -9.5 -9 -15.5 0 -15.5C9 -15.5 15 -9.5 14.5 1Z', fill: C.yellow, stroke: C.yellowLine, width: LINE },
    { d: 'M-3.6 -1V-15.8C-3.2 -17.5 3.2 -17.5 3.6 -15.8V-1', fill: C.yellowPale, stroke: C.yellowLine, width: LINE },
    { d: 'M-17.5 .5C-8 -2.7 10 -2.7 20.5 1.3C22 2 21.7 4.2 19.7 4C8 2 -6.5 1.6 -17 3.6C-19.3 3.9 -19.7 1.2 -17.5 .5Z', fill: C.yellow, stroke: C.yellowLine, width: LINE },
  ],
  captain: [
    { d: 'M-14 -2.5C-20.5 -6.5 -22 -11.5 -18 -14C-10 -19 10 -19 18 -14C22 -11.5 20.5 -6.5 14 -2.5Z', fill: C.white, stroke: C.grey, width: LINE },
    { d: 'M-14.3 -5C-6 -7.3 6 -7.3 14.3 -5V1.2C6 -.8 -6 -.8 -14.3 1.2Z', fill: C.navy, stroke: C.navyLine, width: 1 },
    { d: 'M-7 .2C2 -1.6 12.5 -.4 19.5 4C20.7 5.3 19.8 6.5 18.2 6C10 3.2 0 2.8 -6.3 4C-9.3 4 -9.7 .9 -7 .2Z', fill: C.dark },
    { d: oval(2, -8, 2.7), fill: C.yellow, stroke: C.yellowLine, width: 1 },
  ],
  beret: [
    { d: 'M1 -12.3C1 -14.7 1.7 -16.5 3.3 -17.8', stroke: C.redLine, width: 2.2 },
    { d: 'M-14.7 1C-23 -2.3 -23 -10 -14 -12.7C-3 -16 12.5 -14.7 17.3 -8.7C19.7 -5 17.3 -.7 14 1.2C5 -1.6 -6.5 -1.6 -14.7 1Z', fill: C.red, stroke: C.redLine, width: LINE },
    { d: 'M-15 -.8C-6 -3.6 6.5 -3.6 14.7 -.8V2.8C6 .4 -6 .4 -14.7 2.8Z', fill: C.redLine },
  ],
  nightcap: [
    { d: 'M-14.5 0C-15.5 -10.5 -6.5 -20 5.7 -19.3C16.3 -18.5 23.7 -11.3 25.3 -.8C19.7 -5.7 15.5 -6.5 13 0Z', fill: C.navy, stroke: C.navyLine, width: LINE },
    { d: 'M-8 -12C-3.2 -8 -1.6 -5 -1.6 -1M1.6 -18.5C8 -14.5 10.5 -10.5 11.3 -5', stroke: C.navyPale, width: 1.9 },
    { d: oval(25.3, 2, 3.8), fill: C.navyPale, stroke: C.navyLine, width: LINE },
    { d: 'M-17 -1.6C-17.5 -4 -15.5 -4.8 -13.4 -4.2C-5 -2.4 5 -2.4 13.4 -4.2C15.5 -4.8 17.5 -4 17 -1.6L16.6 1.6C16.6 3.6 15 4 13 3.6C5 2 -5 2 -13 3.6C-15 4 -16.6 3.6 -16.6 1.6Z', fill: C.navyPale, stroke: C.navyLine, width: LINE },
  ],
  propeller: [
    { d: 'M-14.5 1C-15.5 -9 -9 -14.3 0 -14.3C9 -14.3 15.5 -9 14.5 1Z', fill: C.leaf, stroke: C.leafLine, width: LINE },
    { d: 'M-5.3 1C-6.5 -6.5 -5 -12 0 -14.3C5 -12 6.5 -6.5 5.3 1Z', fill: C.leafPale, stroke: C.leafLine, width: 1.1 },
    { d: 'M0 -14V-18.7', stroke: C.leafLine, width: 1.7 },
    { d: 'M0 -19.5C-5 -24.5 -14 -24.5 -16.3 -21.5C-14.7 -17.5 -5.7 -17 0 -19.5C5.7 -22 14.7 -21.5 16.3 -17.5C14 -14.7 5 -14.7 0 -19.5Z', fill: C.yellow, stroke: C.yellowLine, width: 1.3 },
  ],
  sprout: [
    { d: 'M0 2.5C-.8 -4 0 -9 2.5 -13.8', stroke: C.leafLine, width: 1.9 },
    { d: 'M2 -11.3C-2.5 -10.5 -9 -12.5 -11 -18.7C-5 -21 1.6 -18.3 2.5 -11.8Z', fill: C.leaf, stroke: C.leafLine, width: LINE },
    { d: 'M2.5 -13C4 -19 10.5 -22.7 16.7 -20.7C16.3 -14.3 9.3 -10.2 2.5 -13Z', fill: C.leafPale, stroke: C.leafLine, width: LINE },
  ],
};

const n = (v: number): number => Math.round(v * 10) / 10;

export function wornShapes(wears: Wears, rig: Rig): Worn {
  const [x, y] = rig.eye;
  const [fx, fy] = rig.farEye ?? [x + 28, y - 2];
  // The far lens is seen from the side; on one with a single eye, only its rim shows at the edge.
  const lenses = (r: number): string => `${oval(x, y, r)}${rig.farEye ? oval(fx - 0.5, fy, r * 0.62, r * 0.94) : ''}`;
  const bridge = (r: number): string => (rig.farEye ? `M${n(x + r)} ${n(y - 1)}C${n(x + r + 5)} ${n(y - 4.5)} ${n(fx - 9)} ${n(fy - 4)} ${n(fx - 0.5 - r * 0.62)} ${n(fy - 1)}` : `M${n(x + r)} ${n(y - 1)}C${n(x + r + 6)} ${n(y - 4.5)} ${n(x + 20)} ${n(y - 5)} ${n(x + 27)} ${n(y - 3.5)}`);
  switch (wears) {
    case 'nothing':
      return {};
    case 'glasses':
      return { shapes: [{ d: lenses(6.4), fill: 'rgba(255,255,255,0.18)', stroke: C.brass, width: 1.7 }, { d: `${bridge(6.4)}M${n(x - 6.4)} ${n(y - 1)}L${n(x - 14)} ${n(y - 3.5)}`, stroke: C.brass, width: 1.7 }] };
    case 'goggles':
      return { shapes: [{ d: `M${n(x - 6.5)} ${n(y - 1.5)}C${n(x - 14)} ${n(y - 3)} ${n(x - 20)} ${n(y - 7)} ${n(x - 24)} ${n(y - 12)}`, stroke: C.redLine, width: 3.2 }, { d: bridge(6.8), stroke: C.redLine, width: 3.2 }, { d: lenses(7), fill: 'rgba(205,228,236,0.34)', stroke: C.redLine, width: 3.6 }, { d: lenses(7), stroke: C.red, width: 1.6 }] };
    case 'headphones': {
      const [hx, hy, , size] = rig.hat;
      const [ex, ey] = [x - 13, y - 2];
      const band = `M${n(ex)} ${n(ey - 4)}C${n(ex - 1.5)} ${n(hy + 6)} ${n(hx - 14 * size)} ${n(hy - 3.5)} ${n(hx)} ${n(hy - 4)}C${n(hx + 6)} ${n(hy - 4)} ${n(hx + 10)} ${n(hy - 3)} ${n(hx + 13)} ${n(hy - 0.5)}`;
      return { shapes: [{ d: band, stroke: C.redLine, width: 4.6 }, { d: band, stroke: C.red, width: 2 }, { d: oval(ex, ey, 5.4, 7.2, 6), fill: C.red, stroke: C.redLine, width: LINE }, { d: oval(ex + 0.4, ey, 2.6, 3.9, 6), fill: C.redPale }] };
    }
    default:
      return { onHead: HATS[wears]! };
  }
}
