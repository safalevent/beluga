import { type MetricSeries, type RunSummary, RUN_STATE_INFO, type Sentinel, type SentinelState, isLive } from '@beluga/core/sentinel/model.js';
import { formatMetric, metricWords } from '@beluga/core/sentinel/metrics.js';
import { headlineOf, whenText } from '../sentinel-model.js';

/**
 * What a sentinel looks like at a glance: a picture of what it does, not a sentence about it. The
 * number it keeps and how it moved, the days it was busy, or how its last runs went. Pure.
 */
export type Glance =
  | { readonly kind: 'number'; readonly label: string; readonly value: string; readonly change?: string; readonly tone: 'good' | 'bad' | 'none'; readonly points: readonly number[] }
  | { readonly kind: 'bars'; /** What it keeps, not how often it was called. */ readonly kept?: true; readonly label: string; readonly value: string; readonly bars: ReadonlyArray<{ readonly key: string; readonly value: number }> }
  | { readonly kind: 'runs'; readonly runs: ReadonlyArray<{ readonly id: string; readonly tone: 'ok' | 'error' | 'muted' | 'live' | 'waits'; readonly label: string }> }
  | { readonly kind: 'steps'; readonly steps: ReadonlyArray<{ readonly id: string; readonly name: string; readonly state: 'done' | 'now' | 'ahead' }> };

export const RUNS_SHOWN = 14;
/** Steps of a run going now: the one it is on, and those around it. */
const STEPS_SHOWN = 4;
const DAY = 86_400_000;
const DAYS = 7;
const BARS = 14;
const POINTS = 24;

const numberOf = (m: MetricSeries): Glance => {
  const w = metricWords(m, 'previous');
  return { kind: 'number', label: m.label, value: w.value ?? '–', ...(w.change && w.change !== 'no change' ? { change: w.change.replace(/ \([^)]*\)$/, '') } : {}), tone: w.tone === 'good' || w.tone === 'bad' ? w.tone : 'none', points: m.points.slice(-POINTS).map((p) => p.value) };
};

const toneOf = (r: RunSummary): 'ok' | 'error' | 'muted' | 'live' | 'waits' => (r.state === 'needs-you' ? 'waits' : isLive(r.state) ? 'live' : r.state === 'done' ? 'ok' : r.state === 'failed' ? 'error' : 'muted');

/** `metric`: the number a question of its is about; that one then. None: nothing to show yet. */
export function glanceOf(state: Pick<SentinelState, 'runs' | 'metrics' | 'live'>, s: Sentinel, now: number, metric?: string): Glance | undefined {
  const mine = state.runs.filter((r) => r.sentinelId === s.id);
  const last = mine.at(-1);
  if (last?.state === 'running' && s.steps.length > 1) {
    const at = state.live[last.id]?.stepId;
    const steps = s.steps.map((st) => {
      const r = last.steps.find((x) => x.id === st.id);
      return { id: st.id, name: st.name, state: st.id === at || r?.state === 'running' ? ('now' as const) : r && r.state !== 'waiting' ? ('done' as const) : ('ahead' as const) };
    });
    const here = Math.max(0, steps.findIndex((x) => x.state === 'now') - 1);
    return { kind: 'steps', steps: steps.slice(Math.min(here, Math.max(0, steps.length - STEPS_SHOWN))).slice(0, STEPS_SHOWN) };
  }
  const metrics = Object.values(state.metrics?.[s.id] ?? {});
  const asked = metric === undefined ? undefined : metrics.find((m) => m.name === metric && m.kind === 'number');
  const number = asked ?? metrics.find((m) => m.kind === 'number' && m.points.length > 0);
  if (number) return numberOf(number);
  const series = metrics.find((m) => m.kind === 'series' && (m.series?.length ?? 0) > 1);
  if (series?.series) {
    const bars = series.series.slice(-BARS).map((p, i) => ({ key: `${i}${p.x}`, value: p.y }));
    return { kind: 'bars', kept: true, label: series.label, value: formatMetric(bars.at(-1)!.value, series.unit), bars };
  }
  // One that something starts: how busy its days were.
  if (s.trigger.kind !== 'schedule' && s.trigger.kind !== 'once' && mine.length > 1 && last?.state !== 'needs-you' && last?.state !== 'failed') {
    const today = new Date(now).setHours(0, 0, 0, 0);
    const bars = Array.from({ length: DAYS }, (_, i) => {
      const from = today - (DAYS - 1 - i) * DAY;
      return { key: String(from), value: mine.filter((r) => r.startedAt >= from && r.startedAt < from + DAY).length };
    });
    const all = bars.reduce((n, b) => n + b.value, 0);
    if (all) return { kind: 'bars', label: 'Times this week', value: String(all), bars };
  }
  if (!mine.length) return undefined;
  return { kind: 'runs', runs: mine.slice(-RUNS_SHOWN).map((r) => ({ id: r.id, tone: toneOf(r), label: `${whenText(r.startedAt, now)} · ${RUN_STATE_INFO[r.state].label} · ${headlineOf(r)}` })) };
}

/** What it said, with the one thing that matters set apart: its question, else its first sentence. `first`: how it begins. */
export function splitSaid(text: string): { readonly main: string; readonly rest?: string; readonly first?: string } {
  const plain = text.replace(/\s+/g, ' ').trim();
  const parts = plain.split(/(?<=[.!?…])\s+(?=[\p{Lu}\d“"$])/u);
  if (parts.length < 2) return { main: plain, ...(plain ? { first: plain } : {}) };
  if (/\?["”]?$/.test(parts.at(-1)!)) return { main: parts.at(-1)!, rest: parts.slice(0, -1).join(' '), first: parts[0]! };
  return { main: parts[0]!, rest: parts.slice(1).join(' '), first: parts[0]! };
}
