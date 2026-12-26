import { memo } from 'react';
import s from './petunias.module.css';

/**
 * A bowl of petunias. It falls next to every new whale, as one did in the book Beluga owes its name
 * to, and it does not think much of it. Drawn in the whales' hand: one line a shade darker than what
 * it goes round, matte colours, nothing that shines.
 */

const TAU = 2 * Math.PI;
const at = (k: number, a: number): string => `${(k * Math.cos(a)).toFixed(2)} ${(k * Math.sin(a)).toFixed(2)}`;
/** A flower from the front: five soft lobes. */
const bloom = (r: number): string => `M${Array.from({ length: 60 }, (_, i) => at(r * (0.76 + 0.24 * Math.abs(Math.sin((i / 60) * 2.5 * TAU)) ** 0.7), (i / 60) * TAU - Math.PI / 2 + Math.PI / 5)).join('L')}Z`;
/** The pale star in its throat, a thin ray into each lobe. */
const star = (r: number): string => `M${Array.from({ length: 10 }, (_, i) => at(i % 2 ? r * 0.2 : r, (i / 10) * TAU - Math.PI / 2)).join('L')}Z`;
const BLOOM = bloom(12);
const STAR = star(7);
/** A leaf that grows up from 0,0, and the line in it. */
const LEAF = 'M0 1C-6.5 -3 -7.5 -11.5 0 -19C7.5 -11.5 6.5 -3 0 1Z';
const VEIN = 'M0 -2V-11.5';

const Leaf = ({ x, y, lean, big = 1 }: { x: number; y: number; lean: number; big?: number }) => (
  <g className={s.leaf} transform={`translate(${x} ${y}) rotate(${lean}) scale(${big})`}>
    <path d={LEAF} />
    <path d={VEIN} />
  </g>
);
const Flower = ({ x, y, lean, tint, big = 1 }: { x: number; y: number; lean: number; tint: 'violet' | 'pink' | 'cream'; big?: number }) => (
  <g transform={`translate(${x} ${y}) rotate(${lean}) scale(${big})`} data-tint={tint} className={s.flower}>
    <path d={BLOOM} />
    <path d={STAR} />
    <circle r={1.5} />
  </g>
);
const PETAL = 'M0 0C2.6 -3.2 6.2 -2 5.6 1.2C5 4 1.6 3.6 0 0Z';

/** `falls`: the air goes through it, from below. `floats`: it is on the water. */
export const Petunias = memo(function Petunias({ size, does }: { size: number; does: 'falls' | 'floats' }) {
  return (
    <svg className={s.petunias} width={size} height={(size * 84) / 80} viewBox="0 0 80 84" data-does={does} aria-hidden="true">
      <g className={s.behind}>
        <Leaf x={24} y={46} lean={-74} />
        <Leaf x={25} y={42} lean={-46} />
        <Leaf x={57} y={46} lean={74} />
        <Leaf x={56} y={42} lean={48} />
        <Leaf x={41} y={36} lean={2} big={0.95} />
        <path className={s.stem} d="M34 46C33 38 31 32 30 25M46 46C47 38 49 33 51 26" />
        <Flower x={29} y={20} lean={-10} tint="violet" big={0.92} />
        <Flower x={52} y={21} lean={16} tint="pink" big={0.86} />
      </g>
      <path className={s.bowl} d="M16.5 51C16.5 69 24 80 40 80C56 80 63.5 69 63.5 51Z" />
      <path className={s.shade} d="M56 54C55.5 64 51.5 71.5 44 75.5" />
      <path className={s.rim} d="M15.5 43.5H64.5C66.6 43.5 68 45 68 47.2C68 49.4 66.6 51 64.5 51H15.5C13.4 51 12 49.4 12 47.2C12 45 13.4 43.5 15.5 43.5Z" />
      <g className={s.before}>
        <Leaf x={40} y={42} lean={164} big={0.72} />
        <Flower x={26} y={39} lean={6} tint="violet" big={1.06} />
        <Flower x={54} y={40} lean={-12} tint="cream" big={0.94} />
      </g>
      {does === 'falls' ? (
        <g className={s.petals}>
          <path d={PETAL} transform="translate(12 12)" />
          <path d={PETAL} transform="translate(66 16) rotate(70)" />
          <path d={PETAL} transform="translate(38 4) rotate(-50)" />
        </g>
      ) : null}
    </svg>
  );
});
