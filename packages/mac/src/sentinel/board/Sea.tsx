import { type ReactNode, createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { type MetricPoint, type MetricUnit, type Sentinel, lastRunOf } from '@beluga/core/sentinel/model.js';
import { formatMetric } from '@beluga/core/sentinel/metrics.js';
import type { Mood } from '@beluga/shared/creature.js';
import { nearestTo, seaBars, seaShape } from '@beluga/shared/sea-chart.js';
import { Tip } from '../../components/ui.js';
import { ago } from '../../tasks/tasks-model.js';
import { Creature } from '../bot/Creature.js';
import { Swell } from '../bot/Swell.js';
import { whenText } from '../sentinel-model.js';
import { useSentinelActions, useSentinelState } from '../use-sentinel.js';
import s from './sea.module.css';

/**
 * What a widget draws, in the water of the whale that fills it (docs/sentinel-bots.md, Widgets): a
 * number's history is the surface, and it floats on the newest value; a goal is a tank that fills;
 * bars stand in it. Drawn to the pixel of its box, never stretched, so a whale is never squashed.
 */

/** The size of a box, now and whenever it changes. */
export function useBox(): { readonly ref: React.RefObject<HTMLDivElement | null>; readonly width: number; readonly height: number } {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Its own size, not as a scaled preview shows it.
    const measure = (): void => setSize((was) => (was.width === el.offsetWidth && was.height === el.offsetHeight ? was : { width: el.offsetWidth, height: el.offsetHeight }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return { ref, ...size };
}

/** Whether the whale in this widget says that it waits for you: on a board, only in the first of its widgets. */
export const Speaks = createContext(true);

/** The whale a widget is of, in it: point at it for who it is, click it for its chat. */
export function Filler({ item, size, mood, still }: { item: Sentinel; size: number; mood?: Mood; still?: boolean | undefined }) {
  const speaks = useContext(Speaks);
  const a = useSentinelActions();
  const state = useSentinelState();
  const me = botOf(item);
  const last = lastRunOf(state, item.id);
  const asks = speaks && state.chats?.chats.find((c) => c.sentinelId === item.id)?.ask !== undefined;
  const looks: Mood = item.paused ? 'asleep' : asks ? 'asking' : last?.state === 'failed' ? 'sorry' : (mood ?? 'idle');
  return (
    <Tip label={`${me.name} keeps this: ${item.name}${last?.endedAt ? ` · ${ago(last.endedAt)}` : ''}${asks ? ' · waits for your answer' : ''}`}>
      <button type="button" className={s.filler} data-grab="" aria-label={`From ${me.name}, ${item.name}${asks ? ', waits for your answer' : ''}`} onClick={() => a.open(item.id)}>
        <Creature bot={me} mood={looks} size={size} {...(still ? { still } : {})} />
        {asks ? <span className={s.asks}>?</span> : null}
      </button>
    </Tip>
  );
}

const DAY = 86_400_000;
/** The first, the middle and the newest day, said in the water. */
function daysOf(points: readonly MetricPoint[]): ReadonlyArray<{ readonly at: number; readonly text: string }> {
  const [first, last] = [points[0]!, points.at(-1)!];
  const whole = last.at - first.at > 2 * DAY;
  const text = (ms: number): string => (whole ? new Date(ms).toLocaleDateString([], last.at - first.at > 6 * DAY ? { day: 'numeric', month: 'short' } : { weekday: 'short' }) : new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  const middle = points[Math.floor(points.length / 2)]!;
  return points.length > 4 ? [first, middle].map((p) => ({ at: points.indexOf(p) / (points.length - 1), text: text(p.at) })) : [{ at: 0, text: text(first.at) }];
}

/** A number's history. `onAt`: the value the pointer is at (none: it left); `detail`: its days, and the highest. */
export function Sea({ points, unit, item, whale, top, left = 0, detail, onAt, onPick }: { /** Where the history begins (a share of the width): the words have the rest. */ left?: number; points: readonly MetricPoint[]; unit: MetricUnit; item: Sentinel | undefined; whale: number; top: number; detail?: boolean; onAt?: (i: number | undefined) => void; onPick?: (i: number) => void }) {
  const { ref, width, height } = useBox();
  const [at, setAt] = useState<number>();
  const values = useMemo(() => points.map((p) => p.value), [points]);
  const floor = Math.round(Math.min(height * 0.3, detail ? 44 : 26));
  const shape = useMemo(() => (width && height ? seaShape(values, { width, height, top, floor, left: Math.min(width * left, 230), right: item ? whale * 0.62 + 8 : 14 }) : undefined), [values, width, height, top, floor, left, whale, item]);
  const point = (i: number | undefined): void => (setAt(i), onAt?.(i));
  const pointed = at === undefined ? undefined : shape?.at.find((p) => p.i === at);
  const high = detail && shape && points.length > 3 && shape.high.i !== shape.last.i ? shape.high : undefined;
  return (
    <div
      ref={ref}
      className={s.sea}
      onPointerMove={(e) => {
        if (!shape || points.length < 2) return;
        const box = e.currentTarget.getBoundingClientRect();
        const near = nearestTo(shape.at, ((e.clientX - box.left) / (box.width || 1)) * width);
        if (near.i !== at) point(near.i);
      }}
      onPointerLeave={() => point(undefined)}
      onClick={() => at !== undefined && onPick?.(at)}
    >
      {shape ? (
        <>
          <svg className={s.layer} width={width} height={height} aria-hidden="true">
            <path className={s.behind} d={shape.back} />
          </svg>
          {item ? (
            <span className={s.floats} data-away={pointed && shape.last.x - pointed.x < whale * 0.55 && pointed.i !== shape.last.i ? '' : undefined} style={{ transform: `translate(${(shape.last.x - whale / 2).toFixed(1)}px, ${(shape.last.y - height + whale * 0.17).toFixed(1)}px) rotate(${shape.tilt.toFixed(1)}deg)` }}>
              <Filler item={item} size={whale} />
            </span>
          ) : null}
          <svg className={s.layer} width={width} height={height} aria-hidden="true">
            <path className={s.water} d={shape.fill} />
            <path className={s.surface} d={shape.line} />
            {pointed ? (
              <>
                <path className={s.plumb} d={`M${pointed.x} ${pointed.y + 5}V${height}`} />
                <circle className={s.drop} cx={pointed.x} cy={pointed.y} r={4.5} />
              </>
            ) : null}
          </svg>
          {high && !pointed ? (
            <span className={s.high} style={{ left: Math.max(6, Math.min(width - 92, high.x - 30)), top: Math.max(0, high.y - 24) }}>
              {formatMetric(points[high.i]!.value, unit)}
            </span>
          ) : null}
          {detail
            ? daysOf(points).map((d, i) => (
                <span key={i} className={s.day} style={{ left: `${Math.max(14, shape.at[0]!.x + d.at * (shape.last.x - shape.at[0]!.x))}px` }} data-first={i ? undefined : ''}>
                  {d.text}
                </span>
              ))
            : null}
        </>
      ) : null}
    </div>
  );
}

/** What the pointer is at, in words: "Tuesday, 7:00". */
export const pointedWhen = (p: MetricPoint, now: number): string => whenText(p.at, now);

/** Bars that stand in the water, each with its name under it; the newest is the strongest, and the whale sits on it. */
export function SeaBars({ values, unit, item, whale }: { values: ReadonlyArray<{ readonly x: string; readonly y: number }>; unit: MetricUnit; item: Sentinel | undefined; whale: number }) {
  const { ref, width, height } = useBox();
  const [at, setAt] = useState<number>();
  const shown = width ? values.slice(-Math.max(4, Math.floor(width / 22))) : [];
  const box = { width: width - 16, height, top: whale * 0.78 + 14, floor: 30, right: 0 };
  const bars = shown.length && height ? seaBars(shown.map((v) => v.y), box) : [];
  const most = shown.reduce((best, v, i) => (v.y > shown[best]!.y ? i : best), 0);
  const told = at ?? most;
  // Names under as many as fit, the newest among them.
  const every = Math.max(1, Math.ceil((shown.length * 46) / Math.max(1, width)));
  const newest = bars.at(-1);
  return (
    <div ref={ref} className={s.sea} data-bars="" onPointerLeave={() => setAt(undefined)} role="img" aria-label={shown.map((v) => `${v.x}: ${formatMetric(v.y, unit)}`).join(', ')}>
      {bars.length ? (
        <>
          <svg className={s.layer} width={width} height={height} aria-hidden="true">
            <g transform="translate(8 0)">
              {bars.map((b, i) => (
                <g key={i} onPointerEnter={() => setAt(i)}>
                  <rect x={b.x - (box.width / bars.length - b.width) / 2} y={0} width={box.width / bars.length} height={height} fill="transparent" />
                  <rect className={s.bar} data-on={i === told ? '' : undefined} data-newest={i === bars.length - 1 ? '' : undefined} x={b.x} y={b.y} width={b.width} height={b.height + 14} rx={Math.min(7, b.width / 2.4)} />
                </g>
              ))}
            </g>
          </svg>
          {item && newest ? (
            <span className={s.floats} style={{ transform: `translate(${(8 + newest.x + newest.width / 2 - whale / 2 - Math.max(0, newest.x + newest.width / 2 + whale / 2 - box.width)).toFixed(1)}px, ${(newest.y - height + whale * 0.1).toFixed(1)}px)` }}>
              <Filler item={item} size={whale} />
            </span>
          ) : null}
          <span className={s.floor} />
          {told !== bars.length - 1 || at !== undefined || !item ? (
            <span className={s.high} style={{ left: 8 + bars[told]!.x + bars[told]!.width / 2, top: Math.max(0, bars[told]!.y - 21), translate: '-50% 0' }}>
              {formatMetric(shown[told]!.y, unit)}
            </span>
          ) : null}
          {shown.map((v, i) =>
            (shown.length - 1 - i) % every ? null : (
              <span key={i} className={s.day} data-under="" style={{ left: 8 + bars[i]!.x + bars[i]!.width / 2 }}>
                {v.x}
              </span>
            ),
          )}
        </>
      ) : null}
    </div>
  );
}

/** How high the water stands when it is empty, and at the goal (percent of the widget). */
const EMPTY = 9;
const THERE = 62;
/** A goal: the tank fills up, and the whale rises with it. */
export function Tank({ share, item, whale, goal }: { share: number; item: Sentinel | undefined; whale: number; goal?: ReactNode }) {
  const level = EMPTY + Math.max(0, Math.min(1.14, share)) * (THERE - EMPTY);
  return (
    <div className={s.tank}>
      {goal && share < 1 ? (
        <span className={s.goal} style={{ bottom: `${THERE}%` }}>
          <b>{goal}</b>
        </span>
      ) : null}
      <span className={s.filled} style={{ height: `${level.toFixed(1)}%` }}>
        <Swell wave="back" className={s.waveBack!} />
        {item ? (
          <span className={s.rises} data-there={share >= 1 || undefined} data-small={goal ? undefined : ''}>
            <Filler item={item} size={whale} {...(share >= 1 ? { mood: 'happy' as const } : {})} />
          </span>
        ) : null}
        <Swell wave="front" className={s.waveFront!} />
        <i />
      </span>
    </div>
  );
}
