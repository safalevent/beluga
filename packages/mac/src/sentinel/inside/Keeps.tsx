import { useEffect, useState } from 'react';
import { REMEMBER_DAYS, rememberWords } from '@beluga/core/sentinel/bot.js';
import { sizeWords } from '@beluga/core/sentinel/columns.js';
import { formatMetric } from '@beluga/core/sentinel/metrics.js';
import type { MetricSeries, Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { Spark } from '../../components/views/Stats.js';
import { useApp } from '../../lib/beluga.js';
import { useSentinelActions, useSentinelState } from '../use-sentinel.js';
import s from './inside.module.css';

const SHOWN = 4;

/** What it remembers: the things it keeps with where they stand now, how much room it all takes, and for how long. */
export function Keeps({ item, save, onAll }: { item: Sentinel; save: (patch: SentinelPatch) => void; onAll: () => void }) {
  const state = useSentinelState();
  const a = useSentinelActions();
  const kept = Object.values(state.metrics?.[item.id] ?? {});
  const [bytes, setBytes] = useState<number>();
  const last = useApp((st) => st.sentinel.runs.filter((r) => r.sentinelId === item.id).reduce((n, r) => Math.max(n, r.endedAt ?? 0), 0));
  useEffect(() => {
    let alive = true;
    if (item.from) return;
    a.api.dataList(item.id).then(
      ({ bytes: b }) => alive && setBytes(b.runs + b.documents + b.numbers + b.chat),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [a, item.id, item.from, last, item.remember]);
  const days = item.remember ?? 0;
  const stops: number[] = (REMEMBER_DAYS as readonly number[]).includes(days) ? [...REMEMBER_DAYS] : [...REMEMBER_DAYS.filter(Boolean), days].sort((x, y) => x - y).concat(0);
  return (
    <section className={s.block} aria-label="What I remember">
      <h3 className={s.title}>What I remember</h3>
      {kept.length ? (
        <div className={s.kept}>
          {kept.slice(0, SHOWN).map((m) => (
            <button key={m.name} type="button" className={s.keep} onClick={onAll}>
              <span className={s.keepName}>{m.label}</span>
              {m.kind === 'number' && m.points.length > 1 ? (
                <span className={s.keepSpark}>
                  <Spark values={m.points.slice(-24).map((p) => p.value)} good={undefined} />
                </span>
              ) : null}
              <span className={s.keepNow}>{nowOf(m)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className={s.span} role="radiogroup" aria-label="How long I remember my runs">
        {stops.map((d, i) => (
          <button key={d} type="button" role="radio" aria-checked={d === days} data-past={i < stops.indexOf(days) || undefined} onClick={() => save({ remember: d })}>
            <i aria-hidden="true" />
            <span>{d ? rememberWords(d) : 'Forever'}</span>
          </button>
        ))}
      </div>
      <p className={s.quiet}>
        {days ? 'What I did before that, I let go of. Numbers stay on their charts.' : 'I keep everything I did.'}{' '}
        {bytes !== undefined ? (
          <button type="button" className={s.link} onClick={onAll}>
            {bytes ? `${sizeWords(bytes)} so far` : 'Nothing yet'}
            <Icon name="chevronRight" size={10} />
          </button>
        ) : null}
      </p>
    </section>
  );
}

function nowOf(m: MetricSeries): string {
  if (m.kind === 'rows') return `${m.rows?.length ?? 0} rows`;
  if (m.kind === 'series') return `${m.series?.length ?? 0} points`;
  if (m.kind === 'output') return 'its text';
  const last = m.points.at(-1);
  return last ? formatMetric(last.value, m.unit) : '—';
}
