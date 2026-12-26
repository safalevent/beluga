import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import type { Mood } from '@beluga/shared/creature.js';
import type { Bot } from '@beluga/core/sentinel/model.js';
import { Creature } from './Creature.js';
import { CLOSE_AT, DIVE, FROM, IN_MS, LEAP, OUT_MS, pondAt } from './pond-shape.js';
import s from './leap.module.css';

/**
 * How one comes and goes: up out of the water in an arc, a splash, and it floats; then nose first
 * under again, its tail last. It never turns round, a drawing has no other side to show.
 */

/** Drops that fly up and fall back: how far to the side and how high (px), how big, and when after the others (ms). */
const DROPS: ReadonlyArray<readonly [x: number, y: number, size: number, late: number]> = [
  [-58, 44, 6, 20],
  [-37, 66, 8, 0],
  [-15, 54, 5, 40],
  [12, 72, 7, 10],
  [33, 50, 9, 0],
  [55, 38, 5, 50],
  [70, 24, 4, 30],
];

export const Splash = ({ when }: { when: 'up' | 'down' | 'under' | 'land' }) => (
  <span className={s.splash} data-when={when} aria-hidden="true">
    {DROPS.map(([x, y, size, late]) => (
      <i key={x} style={{ '--x': `${x}px`, '--y': `${-y}px`, '--size': `${size}px`, '--late': `${late}ms` } as CSSProperties}>
        <b />
      </i>
    ))}
  </span>
);

/**
 * What leaps: the way across, up and down, and how it leans into it, each on its own, so the path is
 * an arc. `left`: it goes to the left. Or it comes from above (Fall.tsx): it falls a while and the
 * sea comes to it, or it drops into water that is there.
 */
export function Leap({ children, leaving, left, way = 'leaps' }: { children: ReactNode; leaving?: boolean; left?: boolean; way?: 'leaps' | 'falls' | 'drops' }) {
  return (
    <span className={s.across} data-way={way} data-leaving={leaving || undefined} style={{ '--way': left ? -1 : 1 } as CSSProperties}>
      <span className={s.up}>
        <span className={s.lean}>
          <span className={s.bob}>{children}</span>
        </span>
      </span>
    </span>
  );
}

const TIMES = { '--from': `${FROM}ms`, '--leap': `${LEAP}ms`, '--dive': `${DIVE}ms`, '--close': `${CLOSE_AT}ms`, '--in': `${IN_MS}ms`, '--out': `${OUT_MS}ms` } as CSSProperties;

/** One in a small pond that runs out under it and closes over it. It looks to the left, at what it says. */
export function Pond({ bot, mood, leaving }: { bot: Bot; mood: Mood; leaving: boolean }) {
  const root = useRef<HTMLSpanElement>(null);
  const [first] = useState(() => pondAt('in', IN_MS));
  // The water is drawn frame by frame, only while something moves it. Its clock is a CSS animation, so it keeps time with the one that leaps.
  useLayoutEffect(() => {
    const el = root.current!;
    const [water, deep, front] = ['water', 'deep', 'front'].map((x) => el.querySelector(`[data-part="${x}"]`)!);
    const light = el.querySelector<SVGGElement>('[data-part="light"]')!;
    const clock = el.getAnimations().find((x) => x instanceof CSSAnimation);
    const show = (ms: number): void => {
      const p = pondAt(leaving ? 'out' : 'in', ms);
      water!.setAttribute('d', p.water);
      deep!.setAttribute('d', p.deep);
      front!.setAttribute('d', p.front);
      light.setAttribute('transform', `translate(110 30) scale(${Math.max(0, p.open[0])} ${Math.max(0, p.open[1])}) translate(-110 -30)`);
    };
    // Without motion there is no clock: it is there.
    if (!clock) return show(leaving ? 0 : IN_MS);
    let frame = 0;
    const tick = (): void => {
      show(Number(clock.currentTime ?? 0));
      if (clock.playState !== 'finished') frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [leaving]);
  return (
    <span ref={root} className={s.pond} data-leaving={leaving || undefined} style={TIMES} aria-hidden="true">
      <svg className={s.pool} viewBox="0 0 220 60">
        <path data-part="water" d={first.water} />
        <path data-part="deep" d={first.deep} />
        <g data-part="light">
          <path d="M34 24.500C48 17.5 68 13.8 90 12.8" />
          <path d="M104 12.400H112" />
          <path d="M152 46.800C166 45 177 42 184 38" />
        </g>
      </svg>
      {/* What it stirs up is around it, not on it. */}
      <svg className={s.rings} viewBox="0 0 220 60">
        <ellipse cx="110" cy="31" rx="82" ry="17" />
        <ellipse cx="110" cy="31" rx="82" ry="17" />
      </svg>
      <Splash when="up" />
      <Splash when="down" />
      {leaving ? <Splash when="under" /> : null}
      <span className={s.hole}>
        <span className={s.place}>
          <Leap left leaving={leaving}>
            <span className={s.left}>
              <Creature bot={bot} mood={mood} size={126} />
            </span>
          </Leap>
        </span>
      </span>
      {/* The water in front of it: it is in it, not on it. */}
      <svg className={s.front} viewBox="0 0 220 60">
        <path data-part="front" d={first.front} />
      </svg>
    </span>
  );
}
