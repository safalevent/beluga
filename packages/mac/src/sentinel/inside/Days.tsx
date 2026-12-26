import { useMemo, useState } from 'react';
import { type Sentinel, runsOf } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { useClock } from '../../lib/window-active.js';
import { headlineOf } from '../sentinel-model.js';
import { useSentinelActions, useSentinelState } from '../use-sentinel.js';
import { type Day, daysOf, howItWent } from './tell.js';
import { CoveredMark } from '../CoveredMark.js';
import s from './inside.module.css';

const HEADS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const dayName = (at: number): string => new Date(at).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

/** How it has been: the last four weeks, a bubble for each day it worked. A day opens to what it did then. */
export function Days({ item }: { item: Sentinel }) {
  const state = useSentinelState();
  const a = useSentinelActions();
  const now = useClock(true, 60_000);
  const runs = runsOf(state, item.id);
  const today = new Date(now).toDateString();
  const days = useMemo(() => daysOf(runs, now), [runs.length, runs[0]?.state, runs[0]?.id, today]);
  const last = [...days].reverse().find((d) => d.runs.length);
  const [picked, setPicked] = useState<number>();
  const day = days.find((d) => d.at === picked && d.runs.length) ?? last;
  const most = Math.max(1, ...days.map((d) => d.runs.length));
  return (
    <section className={s.block} aria-label="How it’s been">
      <h3 className={s.title}>How it’s been</h3>
      <p className={s.sum}>{howItWent(runs)}</p>
      {last ? (
        <>
          <div className={s.days} role="grid" aria-label="The last four weeks">
            {HEADS.map((h, i) => (
              <span key={i} className={s.dayHead} aria-hidden="true">
                {h}
              </span>
            ))}
            {days.map((d) => (
              <DayBubble key={d.at} d={d} most={most} on={d === day} today={new Date(d.at).toDateString() === today} onPick={() => setPicked(d.at)} />
            ))}
          </div>
          {day ? (
            <div className={s.day}>
              <h4>{new Date(day.at).toDateString() === today ? 'Today' : dayName(day.at)}</h4>
              {day.runs.slice(0, 4).map((r) => (
                <button key={r.id} type="button" className={s.ran} data-state={r.state} data-run={r.id} onClick={() => a.openRun(r.id)}>
                  <span className={s.ranWhen}>{new Date(r.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                  <span className={s.ranWhat}>{r.state === 'running' ? 'At it now…' : headlineOf(r)}</span>
                  <CoveredMark run={r} />
                  <Icon name="chevronRight" size={11} />
                </button>
              ))}
              {day.runs.length > 4 ? <span className={s.quiet}>and {day.runs.length - 4} more that day</span> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function DayBubble({ d, most, on, today, onPick }: { d: Day; most: number; on: boolean; today: boolean; onPick: () => void }) {
  const n = d.runs.length;
  // A day with more to it is a bigger bubble.
  const size = n ? 15 + Math.round((Math.log(n + 1) / Math.log(most + 1)) * 11) : 5;
  const said = n ? `${dayName(d.at)}: ${n === 1 ? headlineOf(d.runs[0]!) : `${n} runs${d.mood === 'good' ? ', all went well' : ''}`}` : dayName(d.at);
  return (
    <button type="button" className={s.dayCell} role="gridcell" data-mood={d.ahead ? 'ahead' : d.mood} data-on={on || undefined} data-today={today || undefined} disabled={!n} title={said} aria-label={said} onClick={onPick}>
      <span style={{ width: size, height: size }} />
    </button>
  );
}
