import type { CSSProperties, ReactNode } from 'react';
import { Tip } from '../../components/ui.js';
import { useDark } from '../../lib/use-dark.js';
import { Creature, type CreatureProps, coatStyle } from './Creature.js';
import { Leap, Splash } from './Leap.js';
import { Petunias } from './Petunias.js';
import s from './fall.module.css';

/**
 * A whale that falls out of the sky with a bowl of petunias next to it, as in the book Beluga owes
 * its name to. We fall along with them: they rock where they are, the clouds go up past them. Then
 * either the sea comes (Arrival), or it doesn't yet, and that is how waiting for one looks (Falling).
 */

/** Clouds and wind on the way down: where across (%), where along the way (0 to 1), how wide (px; 0: a line of wind). */
type Passing = readonly [x: number, y: number, size: number];
const FAR: readonly Passing[] = [
  [6, 0.1, 58],
  [82, 0.2, 66],
  [30, 0.36, 50],
  [64, 0.52, 58],
  [14, 0.66, 62],
  [90, 0.76, 52],
  [46, 0.9, 54],
];
const NEAR: readonly Passing[] = [
  [18, 0.06, 0],
  [72, 0.14, 124],
  [40, 0.24, 0],
  [3, 0.34, 138],
  [88, 0.44, 0],
  [55, 0.5, 0],
  [26, 0.6, 0],
  [92, 0.68, 118],
  [66, 0.8, 0],
  [34, 0.88, 128],
  [10, 0.94, 0],
];
/** Those that are still there once they are down. */
const RESTS: readonly Passing[] = [
  [5, 0.16, 96],
  [84, 0.08, 74],
];

const Cloud = ({ of: [x, y, size], from }: { of: Passing; /** In what `y` is said: the length of the way, in px. */ from: number }) => {
  const style = { left: `${x}%`, top: `${Math.round(y * from)}px` } as CSSProperties;
  return size ? (
    <svg className={s.cloud} style={style} width={size} viewBox="0 0 70 36">
      <path d="M13 34C2 34 0 21 11 19C10 7 25 3 32 11C39 2 56 5 56 18C70 18 70 34 58 34Z" />
    </svg>
  ) : (
    <i className={s.wind} style={{ ...style, height: 26 + ((x * 7) % 34) }} />
  );
};

/** The sky they fall through: it stops when the sea is there, or goes on for as long as it takes. */
function Sky({ on }: { on: 'once' | 'always' }) {
  const strip = (of: readonly Passing[], way: number): ReactNode => of.map((c, i) => <Cloud key={i} of={c} from={way} />);
  // Once: all of it is above, past, but for the two that stay. Always: the same way twice, one after the other.
  return (
    <span className={s.sky} data-on={on} aria-hidden="true">
      <span className={s.far}>
        <span className={s.way}>{strip(FAR, 620)}</span>
        {on === 'always' ? <span className={s.way}>{strip(FAR, 620)}</span> : null}
      </span>
      <span className={s.near}>
        <span className={s.way}>{strip(NEAR, 1100)}</span>
        {on === 'always' ? <span className={s.way}>{strip(NEAR, 1100)}</span> : null}
      </span>
      {on === 'once' ? <span className={s.rests}>{strip(RESTS, 264)}</span> : null}
    </span>
  );
}

/** The near water: whoever is in it, is behind it. */
const Shore = () => (
  <svg className={s.shore} viewBox="0 0 600 60" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 10C70 2 130 2 200 10S340 20 420 12 540 2 600 9V60H0Z" />
  </svg>
);

/** The sky it comes out of and the sea it lands in, behind and before what is in them. */
export function Sea({ children }: { children: ReactNode }) {
  return (
    <>
      <Sky on="once" />
      <svg className={s.back} viewBox="0 0 600 60" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 22C70 8 130 8 200 18S340 38 420 24 540 8 600 17V60H0Z" />
      </svg>
      {children}
      <Shore />
    </>
  );
}

/** One that lands in it. `again`: the sea is there already, it only drops in. */
export function Arrival({ again, leaving, children }: { again: boolean; leaving: boolean; children: ReactNode }) {
  return (
    <span className={s.lands} data-again={again || undefined}>
      <Splash when="land" />
      <Leap way={again ? 'drops' : 'falls'} leaving={leaving}>
        {children}
      </Leap>
    </span>
  );
}

/** And next to it, the bowl of petunias. It lands a moment later, and stays. */
export function Bowl({ size }: { size: number }) {
  return (
    <Tip label="Oh no, not again." side="top">
      <span className={s.bowl} data-small="">
        <Splash when="land" />
        <Leap way="falls" left>
          <Petunias size={size} does="floats" />
        </Leap>
      </span>
    </Tip>
  );
}

/** Still on its way: it falls, and the bowl with it, until what it waits for is done. */
export function Falling({ bot, size, children }: { bot: CreatureProps['bot'] & { readonly tint: Parameters<typeof coatStyle>[0] }; size: number; children?: ReactNode }) {
  const dark = useDark();
  return (
    <div className={s.falling} style={coatStyle(bot.tint, dark)} role="status" data-testid="whale-falling">
      <Sky on="always" />
      <span className={s.pair} aria-hidden="true">
        <span className={s.rocks} data-small="">
          <Petunias size={Math.round(size * 0.44)} does="falls" />
        </span>
        <span className={s.rocks}>
          <Creature bot={bot} mood="working" size={size} />
        </span>
      </span>
      {children ? <span className={s.words}>{children}</span> : null}
    </div>
  );
}
