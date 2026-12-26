import { memo, useEffect, useId, useMemo, useRef } from 'react';
import { type Layer, type Mood, type Picture, coatOf, draw, lookOf } from '@beluga/shared/creature.js';
import type { Bot } from '@beluga/core/sentinel/model.js';
import { useDark } from '../../lib/use-dark.js';
import { lifeOf } from './life.js';
import s from './creature.module.css';

/**
 * A sentinel's character (shared/creature.ts), alive: it swims while it works, sleeps when it's
 * paused, and else holds still but for a blink or a flick of its tail now and then (life.ts gives
 * those out, one animal at a time, only to ones on screen in the window you look at). It looks where
 * it is going, never at you. Still with reduced motion.
 */
type Who = Pick<Bot, 'species' | 'tint' | 'wears'>;

export interface CreatureProps {
  readonly bot: Who;
  readonly mood?: Mood;
  /** Its width in px. */
  readonly size: number;
  /** Said to a screen reader; none: it stands beside its name. */
  readonly label?: string;
  /** It never moves by itself. */
  readonly still?: boolean;
  readonly className?: string;
}

const MOVES: Readonly<Record<NonNullable<Layer['moves']>, string>> = { tail: s.tail!, near: s.near!, far: s.far!, eyes: s.eyes! };

function Layers({ picture, clip }: { picture: Picture; clip: string }) {
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <path d={picture.outline} />
        </clipPath>
      </defs>
      <g transform={picture.pose}>
        {picture.layers.map((l) => (
          <g key={l.key} className={l.moves && MOVES[l.moves]} {...(l.pivot ? { style: { transformOrigin: `${l.pivot[0]}px ${l.pivot[1]}px` } } : {})} {...(l.cut ? { clipPath: `url(#${clip})` } : {})} {...(l.place ? { transform: l.place } : {})}>
            {l.strokes.map((x, i) => (
              <path
                key={i}
                d={x.d}
                fill={x.fill ?? 'none'}
                {...(x.stroke ? { stroke: x.stroke, strokeWidth: x.width, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const } : {})}
                {...(x.opacity ? { opacity: x.opacity } : {})}
                {...(x.eye ? { className: s.eye, style: { transformOrigin: `${x.eye[0]}px ${x.eye[1]}px` } } : {})}
              />
            ))}
          </g>
        ))}
      </g>
    </>
  );
}

const usePicture = (bot: Who, mood: Mood, small: boolean): Picture => {
  const dark = useDark();
  return useMemo(() => draw(lookOf(bot), mood, dark, small), [bot.species, bot.tint, bot.wears, mood, dark, small]);
};

export const Creature = memo(function Creature({ bot, mood = 'idle', size, label, still, className }: CreatureProps) {
  const clip = useId();
  const root = useRef<SVGSVGElement>(null);
  const picture = usePicture(bot, mood, size < 60);
  // Now and then: a blink, a flick. Never for one that is asleep, or that swims already.
  const quiet = still || mood === 'asleep' || mood === 'working';
  useEffect(() => (quiet || !root.current ? undefined : lifeOf(root.current)), [quiet]);
  const [, , w, h] = picture.whole.split(' ').map(Number);
  return (
    <svg
      ref={root}
      className={[s.creature, className].filter(Boolean).join(' ')}
      width={size}
      height={(size * h!) / w!}
      viewBox={picture.whole}
      data-mood={mood}
      data-still={still || undefined}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <g className={s.body}>
        <Layers picture={picture} clip={clip} />
      </g>
      {mood === 'asleep' && !still && size >= 48 ? (
        <g className={s.sleep} fill="none" stroke={picture.coat.line} strokeWidth={1.5}>
          <circle cx={104} cy={4} r={2.4} />
          <circle cx={110} cy={-4} r={3.4} />
        </g>
      ) : null}
    </svg>
  );
});

/**
 * Its face close up, in a little water of its own colour: for the small places (beside a message, a
 * row, a tile), where the whole animal would be a smudge.
 */
export const CreatureFace = memo(function CreatureFace({ bot, mood = 'idle', size, className }: Pick<CreatureProps, 'bot' | 'mood' | 'size' | 'className'>) {
  const clip = useId();
  const picture = usePicture(bot, mood, true);
  return (
    <svg className={[s.face, className].filter(Boolean).join(' ')} width={size} height={size} viewBox={picture.face} style={{ '--coat': picture.coat.body } as React.CSSProperties} data-mood={mood} data-still aria-hidden="true">
      <Layers picture={picture} clip={clip} />
    </svg>
  );
});

/** Light words on a dark coat, its ink on a light one: whichever reads better on it. */
const LIGHT = '#fbfcfd';
function wordsOn(body: string, ink: string): string {
  const lum = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return ratio(lum(LIGHT), lum(body)) > ratio(lum(ink), lum(body)) ? LIGHT : ink;
}

/** Its own colours, for what is drawn in them around it: --coat, --coat-line, --coat-ink. */
export const coatStyle = (tint: Bot['tint'], dark: boolean): React.CSSProperties => {
  const c = coatOf(tint, dark);
  return { '--coat': c.body, '--coat-line': c.line, '--coat-ink': wordsOn(c.body, c.ink) } as React.CSSProperties;
};

/** A colour as its coat shows it, for a swatch. */
export const swatchOf = (tint: Bot['tint'], dark: boolean): React.CSSProperties => ({ background: coatOf(tint, dark).body, borderColor: coatOf(tint, dark).line });
