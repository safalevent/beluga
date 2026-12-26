import type { MetricSeries, Sentinel } from '@beluga/core/sentinel/model.js';
import { metricWords } from '@beluga/core/sentinel/metrics.js';
import { Spark } from '../../components/views/Stats.js';
import { useApp } from '../../lib/beluga.js';
import s from './found.module.css';

/** What a message is about, shown and not only told: the numbers that run kept, each with how it got there. */
export function Found({ item, runId, metric, most = 4 }: { item: Sentinel; runId?: string; metric?: string; most?: number }) {
  const all = useApp((st) => st.sentinel.metrics?.[item.id]);
  const mine: readonly MetricSeries[] = Object.values(all ?? {}).filter((m) => m.kind === 'number' && (metric !== undefined ? m.name === metric : runId !== undefined && m.points.some((p) => p.runId === runId)));
  if (!mine.length) return null;
  return (
    <div className={s.found}>
      {mine.slice(0, most).map((m) => {
        // As it stood after that run, not as it is by now.
        const to = metric === undefined ? m.points.findIndex((p) => p.runId === runId) : m.points.length - 1;
        const points = m.points.slice(0, to + 1);
        const w = metricWords({ points, unit: m.unit, better: m.better }, 'previous');
        return (
          <div key={m.name} className={s.one}>
            <span className={s.label}>{m.label}</span>
            <span className={s.value}>{w.value}</span>
            {w.change && w.change !== 'no change' ? (
              <span className={s.change} data-tone={w.tone}>
                {w.change.replace(/ \([^)]*\)$/, '')}
              </span>
            ) : null}
            {points.length > 2 ? <Spark values={points.slice(-20).map((p) => p.value)} good={w.tone === 'good' ? true : w.tone === 'bad' ? false : undefined} /> : null}
          </div>
        );
      })}
    </div>
  );
}
