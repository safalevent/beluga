import { nextRunAt } from '@beluga/core/sentinel/clock.js';
import { RUN_STATE_INFO, type RunState, type SentinelState } from '@beluga/core/sentinel/model.js';
import { clockOf, headlineOf, nextText } from './sentinel-model.js';

/**
 * The day at a glance, above the list: every run of the last 24 hours and every scheduled one of
 * the next 12, each a mark in its half hour. Pure, so it's tested without a window.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const BACK_HOURS = 24;
export const AHEAD_HOURS = 12;
const SLOT = 30 * MINUTE;
/** An hour's name every so many hours. */
const TICK_HOURS = 6;
/** More than this in one half hour says "+n" instead. */
export const MARKS_SHOWN = 4;

export interface StripMark {
  readonly key: string;
  readonly sentinelId: string;
  /** A run that was (none: one still to come). */
  readonly runId?: string;
  readonly tone: (typeof RUN_STATE_INFO)[RunState]['tone'] | 'next';
  readonly live: boolean;
  readonly at: number;
  readonly label: string;
}

export interface StripSlot {
  readonly at: number;
  /** Where it is on the strip, 0 to 1. */
  readonly x: number;
  readonly marks: readonly StripMark[];
  readonly more: number;
}

export interface Strip {
  readonly slots: readonly StripSlot[];
  readonly ticks: ReadonlyArray<{ readonly x: number; readonly label: string }>;
  /** Where now is, 0 to 1. */
  readonly now: number;
  /** How the last 24 hours went. */
  readonly ran: number;
  readonly failed: number;
  readonly ahead: number;
}

/** The runs a schedule still has before `until`, the next one first. A factory's clock isn't ours: only the one it said. */
function upcoming(state: Pick<SentinelState, 'nextAt'>, s: SentinelState['items'][number], now: number, until: number): number[] {
  const first = state.nextAt[s.id];
  if (s.paused || first === undefined || first > until) return [];
  if (s.from) return [first];
  const out = [first];
  while (out.length < 200) {
    const last = out[out.length - 1]!;
    const next = nextRunAt(s.trigger, last, last);
    if (next === undefined || next <= last || next > until) break;
    out.push(next);
  }
  return out.filter((t) => t >= now);
}

export function stripOf(state: Pick<SentinelState, 'items' | 'runs' | 'nextAt'>, now: number): Strip {
  const slotNow = Math.floor(now / SLOT) * SLOT;
  const from = slotNow - BACK_HOURS * HOUR;
  const to = slotNow + AHEAD_HOURS * HOUR + SLOT;
  const span = to - from;
  const names = new Map(state.items.map((s) => [s.id, s.name]));
  const marks: StripMark[] = [];
  let ran = 0;
  let failed = 0;
  for (const run of state.runs) {
    const name = names.get(run.sentinelId);
    if (!name || run.startedAt < from || run.startedAt > now) continue;
    ran++;
    if (run.state === 'failed') failed++;
    const info = RUN_STATE_INFO[run.state];
    marks.push({ key: run.id, sentinelId: run.sentinelId, runId: run.id, tone: info.tone, live: run.state === 'running' || run.state === 'queued', at: run.startedAt, label: `${name} · ${clockOf(run.startedAt)} · ${info.label} · ${headlineOf(run)}` });
  }
  let ahead = 0;
  for (const s of state.items) {
    for (const at of upcoming(state, s, now, to - 1)) {
      ahead++;
      marks.push({ key: `${s.id}:${at}`, sentinelId: s.id, tone: 'next', live: false, at, label: `${s.name} · next ${nextText(at, now)}` });
    }
  }
  const bySlot = new Map<number, StripMark[]>();
  for (const m of marks) {
    const at = Math.floor(m.at / SLOT) * SLOT;
    bySlot.set(at, [...(bySlot.get(at) ?? []), m]);
  }
  // What went wrong or waits is never the one left out of a full half hour.
  const weight = (m: StripMark): number => (m.tone === 'error' ? 0 : m.live || m.tone === 'info' ? 1 : 2);
  const slots = [...bySlot.entries()]
    .sort(([a], [b]) => a - b)
    .map(([at, all]) => {
      const kept = all.length > MARKS_SHOWN ? [...all].sort((a, b) => weight(a) - weight(b) || a.at - b.at).slice(0, MARKS_SHOWN - 1) : all;
      return { at, x: (at + SLOT / 2 - from) / span, marks: [...kept].sort((a, b) => a.at - b.at), more: all.length - kept.length };
    });
  const ticks: Array<{ x: number; label: string }> = [];
  const hour = new Date(from);
  hour.setMinutes(0, 0, 0);
  for (let t = hour.getTime(); t < to; t += HOUR) {
    if (t < from || new Date(t).getHours() % TICK_HOURS) continue;
    ticks.push({ x: (t - from) / span, label: clockOf(t) });
  }
  return { slots, ticks, now: (now - from) / span, ran, failed, ahead };
}
