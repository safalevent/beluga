import { type CSSProperties, type ReactNode, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import type { Mood } from '@beluga/shared/creature.js';
import { powerSaving } from '../../lib/power.js';
import { reducedMotion } from '../../lib/reduced-motion.js';
import { useDark } from '../../lib/use-dark.js';
import { useWindowActive } from '../../lib/window-active.js';
import { useSentinelActions } from '../use-sentinel.js';
import { Creature, coatStyle } from './Creature.js';
import { Splash } from './Leap.js';
import { Swell } from './Swell.js';
import { useMood } from './use-mood.js';
import s from './swimmers.module.css';

/**
 * All of them in the water the message box floats on: they swim by, each at its own pace, always the
 * way they look (a drawing never turns), and one leaps now and then. One that waits for you says so.
 * Point at one to hold it and see who it is; click it to talk to it alone. While your agent thinks for
 * them they hurry. Only transforms move, nothing does with reduced motion or in a window you don't look at.
 */

/** As many as fit without a crowd: the ones that are awake come first. */
const MOST = 12;
/** How near each swims (1: closest, largest, fastest), one after the other. */
const NEAR = [1, 0.35, 0.72, 0.12, 0.86, 0.5, 0.24, 0.62] as const;
const LARGEST = 148;
const SMALLEST = 82;
/** With more than this many, all of them are a little smaller. */
const ROOM_FOR = 6;
/** Seconds to swim across, near and far; one that sleeps drifts. Not far apart: they'd bunch up. */
const FASTEST = 52;
const SLOWEST = 66;
const ASLEEP = 1.35;
/** How much faster: while they all look something up, and in a leap, which goes forward too. */
const HURRY = 2.6;
const FORWARD = 7;
const LEAP_MS = 1_250;
const LEAP_EVERY_MS = [5_000, 11_000] as const;
/** The first one soon after you come in. */
const FIRST_LEAP_MS = 1_600;

/** The sea at the foot of the chat: they swim in it, and what you write with floats on it. `tint` is the water's. */
export function PodSea({ items, busy, roomy, tint, children }: { items: readonly Sentinel[]; busy: boolean; roomy: boolean; tint: Parameters<typeof coatStyle>[0]; children: ReactNode }) {
  const dark = useDark();
  const all = useMemo(() => [...items].sort((x, y) => Number(x.paused) - Number(y.paused)).slice(0, MOST), [items]);
  const leaper = useLeaper(all);
  return (
    <div className={s.sea} style={coatStyle(tint, dark)} data-roomy={roomy || undefined}>
      {all.length ? (
        <div className={s.strip} role="group" aria-label="Your whales" data-testid="pod-swimmers">
          <Swell wave="back" className={s.back!} />
          {all.map((item, i) => (
            <Swimmer key={item.id} item={item} i={i} of={all.length} busy={busy} leap={leaper?.id === item.id ? leaper.n : 0} />
          ))}
          <Swell wave="front" className={s.front!} />
        </div>
      ) : null}
      <div className={s.below}>{children}</div>
    </div>
  );
}

/** Who leaps now: one that is awake, every few seconds, while somebody looks. */
function useLeaper(all: readonly Sentinel[]): { readonly id: string; readonly n: number } | undefined {
  const [leaper, setLeaper] = useState<{ id: string; n: number }>();
  const awake = all.filter((x) => !x.paused).map((x) => x.id);
  const ids = useRef(awake);
  ids.current = awake;
  const looking = useWindowActive();
  useEffect(() => {
    if (!looking || !awake.length) return;
    let timer: ReturnType<typeof setTimeout>;
    const [least, most] = LEAP_EVERY_MS;
    const next = (wait = least + Math.random() * (most - least)): void => {
      timer = setTimeout(() => {
        const id = ids.current[Math.floor(Math.random() * ids.current.length)];
        if (id && !reducedMotion() && !powerSaving()) setLeaper((was) => ({ id, n: (was?.n ?? 0) + 1 }));
        next();
      }, wait);
    };
    next(FIRST_LEAP_MS);
    return () => clearTimeout(timer);
  }, [looking, awake.length > 0]);
  return leaper;
}

const Swimmer = memo(function Swimmer({ item, i, of, busy, leap }: { item: Sentinel; i: number; of: number; busy: boolean; leap: number }) {
  const a = useSentinelActions();
  const bot = botOf(item);
  const own = useMood(item);
  const asleep = own === 'asleep';
  const mood: Mood = busy && !asleep ? 'working' : own;
  const lane = useRef<HTMLSpanElement>(null);
  const [leaping, setLeaping] = useState(false);
  useEffect(() => {
    if (!leap || asleep) return;
    setLeaping(true);
    const t = setTimeout(() => setLeaping(false), LEAP_MS);
    return () => clearTimeout(t);
  }, [leap]);
  // Its place never jumps: only how fast it goes from here changes.
  const rate = leaping ? FORWARD : busy && !asleep ? HURRY : 1;
  useLayoutEffect(() => {
    for (const x of lane.current?.getAnimations() ?? []) x.updatePlaybackRate(rate);
  }, [rate]);
  const near = NEAR[i % NEAR.length]!;
  const crowd = Math.min(1, ROOM_FOR / of) ** 0.45;
  const style = {
    '--size': (((SMALLEST + (LARGEST - SMALLEST) * near) * crowd) / LARGEST).toFixed(3),
    '--takes': `${Math.round((SLOWEST - (SLOWEST - FASTEST) * near) * (asleep ? ASLEEP : 1))}s`,
    // Evenly across, those next to each other not next in the list.
    '--at': (((i * (of > 4 && of % 3 ? 3 : 1)) / of + 0.08) % 1).toFixed(3),
    '--still': ((i + 0.5) / of).toFixed(3),
    '--bob': `${(3.1 + ((i * 7) % 5) * 0.35).toFixed(2)}s`,
    // Further away is higher up; who sleeps lies deeper.
    '--low': `${Math.round((1 - near) * 20) + (asleep ? -4 : 6)}px`,
    zIndex: Math.round(near * 10),
  } as CSSProperties;
  return (
    <span ref={lane} className={s.lane} style={style} data-leaping={leaping || undefined}>
      <button type="button" className={s.whale} aria-label={`${bot.name}: ${item.name}${own === 'asking' ? ', waits for your answer' : ''}`} data-asleep={asleep || undefined} onClick={() => a.open(item.id)}>
        {leaping ? (
          <>
            <Splash when="up" />
            <Splash when="down" />
          </>
        ) : null}
        <span className={s.leap}>
          <span className={s.bob}>
            <Creature bot={bot} mood={mood} size={LARGEST} />
          </span>
        </span>
        {own === 'asking' ? (
          <span className={s.asks} aria-hidden="true">
            ?
          </span>
        ) : null}
        <span className={s.tag}>
          <b>{bot.name}</b>
          <span>{own === 'asking' ? 'Waits for your answer' : item.name}</span>
        </span>
      </button>
    </span>
  );
});
