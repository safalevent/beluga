import { type CSSProperties, type ReactNode, useMemo, useState } from 'react';
import { type Compare, formatMetric } from '@beluga/core/sentinel/metrics.js';
import type { MetricSeries, Sentinel } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { useClock } from '../../lib/window-active.js';
import { numberWords } from '../numbers-model.js';
import { Sea, pointedWhen } from './Sea.js';
import s from './widgets.module.css';

/** The shapes a widget comes in, by the room it has. */
export type Room = 'small' | 'wide' | 'large';
/** How much of the past each shows: a small one its last days, a large one all there is. */
const PAST: Readonly<Record<Room, number>> = { small: 14, wide: 30, large: 90 };
const WHALE: Readonly<Record<Room, number>> = { small: 44, wide: 58, large: 86 };

/**
 * A number: what it is now, large, whether that is better, and its history as the water its whale
 * swims in. Point at the water and the number is what it was then; click there for that run.
 */
export function NumberWidget({ m, compare, title, room, detail = room === 'large', item, note, titleInput, onRun }: { /** With its days and its highest: a history, not only a number. */ detail?: boolean; m: MetricSeries; compare: Compare; title: string; room: Room; item: Sentinel | undefined; note: string | undefined; titleInput?: ReactNode; onRun: (runId: string) => void }) {
  const w = numberWords(m, compare, title);
  const points = useMemo(() => m.points.slice(-(detail ? PAST.large : PAST[room])), [m.points, room, detail]);
  const [at, setAt] = useState<number>();
  const now = useClock(at !== undefined, 60_000);
  const then = at === undefined ? undefined : points[at];
  const value = then ? formatMetric(then.value, m.unit) : w.value;
  return (
    <div className={s.number} data-room={room}>
      <Sea points={points} unit={m.unit} item={item} whale={WHALE[room]} top={room === 'large' ? 112 : room === 'wide' ? 48 : 82} left={room === 'wide' ? 0.44 : 0} detail={detail} onAt={setAt} onPick={(i) => points[i] && onRun(points[i].runId)} />
      <div className={s.words}>
        <span className={s.label}>
          {titleInput ?? <span>{title}</span>}
          {note ? <em>{note}</em> : null}
        </span>
        <strong className={s.value} data-value="" style={{ '--chars': value.length + (w.unit?.length ?? 0) } as CSSProperties}>
          {value}
          {w.unit ? <small>{w.unit}</small> : null}
        </strong>
        {then ? <span className={s.change}>{pointedWhen(then, now)}</span> : <Change w={w} room={room} />}
      </div>
    </div>
  );
}

/** Whether it went up, by how much, and if that is good. The small one says one thing; more room says since when. */
function Change({ w, room }: { w: ReturnType<typeof numberWords>; room: Room }) {
  if (!w.change) return <span className={s.change}>{room === 'small' ? '' : w.vs}</span>;
  const share = /\(([^)]*)\)$/.exec(w.change)?.[1];
  const by = w.change.replace(/ \([^)]*\)$/, '');
  const same = w.change === 'no change';
  return (
    <span className={s.change} data-tone={w.tone} title={`${w.change} ${w.vs}`}>
      {same ? null : <Icon name="up" size={10} className={by.startsWith('+') ? undefined : s.down!} />}
      <b>{same ? 'the same' : room === 'small' ? (share ?? by).replace(/^[+−-]/, '') : by.replace(/^[+−-]/, '')}</b>
      {room === 'small' || same ? null : <span className={s.since}>{w.vs.replace(/^vs /, 'from ')}</span>}
    </span>
  );
}
