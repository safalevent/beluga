import { z } from 'zod';
import { RunsWith } from '../../shared/factory.js';
import { hostOf, type MetricSeries, type RunSummary, type Sentinel, type SentinelAccess, type Step, type Trigger } from './model.js';
import type { MetricLine } from './metrics.js';
import { SavedRunSchema, SavedSentinelSchema } from './schema.js';

/**
 * A factory's sentinels as their owner's computers, and the teammates who follow one, take them
 * (docs/factory.md, Sentinels). The factory answers with what it has: each sentinel, and every run
 * by its id with a stamp that changes when the run does. The taker asks only for the ids it lacks or
 * whose stamp moved, so a week offline, a lost answer or asking twice gives the same copy: nothing
 * is counted, no place is kept on the factory, and a run can't arrive double. Browser-safe.
 */

/** Runs taken in one call. */
export const SYNC_RUNS_MAX = 25;
/** A report's text, at most, as it goes over. */
export const SYNC_REPORT_MAX = 64 * 1024;

const id = z.string().min(1).max(80);

export const SyncEntry = z.object({
  sentinel: SavedSentinelSchema,
  mine: z.boolean(),
  owner: z.string().max(200),
  /** It is the factory's own, no member's; `edit`: you look after it, as one of its admins. An older app reads neither. */
  own: z.literal(true).optional(),
  edit: z.literal(true).optional(),
  access: z.enum(['private', 'claimed', 'open']),
  project: z.object({ name: z.string().max(200), origin: z.string().max(500).optional() }).optional(),
  nextAt: z.number().optional(),
  trouble: z.string().max(1000).optional(),
  /** What its steps with no model of their own run with there. */
  runsWith: RunsWith.optional(),
  /** Every run it keeps there, oldest first: its id and its stamp. */
  runs: z.array(z.tuple([id, z.string().max(80)])).max(1000),
  /** Its numbers: each one's name and when it last kept something. */
  metrics: z.array(z.tuple([z.string().max(80), z.number()])).max(200),
});
export const SyncList = z.object({ v: z.literal(1), items: z.array(z.unknown()).max(500) });
/** Its entries, each read alone: one from a factory with a newer Beluga (a trigger this one doesn't know) takes none of the others with it. `unread`: those, by id. */
export function syncEntries(items: readonly unknown[]): { readonly entries: readonly SyncEntryOf[]; readonly unread: readonly string[] } {
  const entries: SyncEntryOf[] = [];
  const unread: string[] = [];
  for (const raw of items) {
    const read = SyncEntry.safeParse(raw);
    if (read.success) entries.push(read.data as unknown as SyncEntryOf);
    else {
      const named = z.object({ sentinel: z.object({ id }) }).safeParse(raw);
      if (named.success) unread.push(named.data.sentinel.id);
    }
  }
  return { entries, unread };
}
export const SyncRuns = z.array(z.object({ run: SavedRunSchema, report: z.string().optional(), outputs: z.array(z.string().nullable()).optional() })).max(SYNC_RUNS_MAX);

export interface SyncEntryOf {
  readonly sentinel: Sentinel;
  readonly mine: boolean;
  readonly owner: string;
  readonly own?: true;
  readonly edit?: true;
  readonly access: SentinelAccess;
  readonly project?: { readonly name: string; readonly origin?: string };
  readonly nextAt?: number;
  readonly trouble?: string;
  readonly runsWith?: RunsWith;
  readonly runs: ReadonlyArray<readonly [string, string]>;
  readonly metrics: ReadonlyArray<readonly [string, number]>;
}
export interface SyncedRun {
  readonly run: RunSummary;
  readonly report?: string;
  /** Each step's output, for its owner only (its first 12 KB). */
  readonly outputs?: ReadonlyArray<string | null>;
}
export interface SyncedMetric {
  readonly metric: MetricSeries;
  readonly lines: readonly MetricLine[];
}

/** What a run is now, in a few characters: it differs once anything the copy shows did. `whole`: all of it, not a teammate's part (locking it takes the rest back). */
export const runStamp = (r: RunSummary, whole = true): string => `${whole ? '' : 't:'}${r.state}:${r.endedAt ?? 0}:${r.steps.map((s) => s.state[0]).join('')}:${r.tasks.length}${r.putAway ? 'a' : ''}${r.chatDeleted ? 'd' : ''}:${r.headline.length}`.slice(0, 80);

// ---------------------------------------------------------------- what a teammate gets

/** A step without what it does: its name and kind. Its prompt, command, address, headers and query stay with its owner. */
function withoutInsides(step: Step): Step {
  const { id: sid, name } = step;
  switch (step.kind) {
    case 'claude':
      return { kind: 'claude', id: sid, name, prompt: '', where: step.where };
    case 'script':
      return { kind: 'script', id: sid, name, command: '', cwd: step.cwd, timeoutSec: step.timeoutSec };
    case 'notify':
      return { kind: 'notify', id: sid, name, phone: false };
    case 'http':
      return { kind: 'http', id: sid, name, method: step.method, url: '', headers: {}, timeoutSec: step.timeoutSec };
    case 'pr':
      return { kind: 'pr', id: sid, name };
    case 'merge':
      return { kind: 'merge', id: sid, name, require: step.require, method: step.method };
    case 'message':
      return { kind: 'message', id: sid, name, to: '', text: '' };
    case 'chat':
      return { kind: 'chat', id: sid, name, to: '', text: '' };
    case 'friend':
      return { kind: 'friend', id: sid, name, peerId: '', prompt: '' };
    case 'trigger':
      return { kind: 'trigger', id: sid, name, sentinelId: '' };
    case 'measure':
      return { kind: 'measure', id: sid, name, from: step.from, metrics: step.metrics.map(({ name: n, label, unit, better, kind }) => ({ name: n, ...(label ? { label } : {}), ...(unit ? { unit } : {}), ...(better ? { better } : {}), ...(kind ? { kind } : {}) })) };
  }
}

/** When it runs, for a teammate: an address says its host only (its path can hold a key). */
function triggerFor(t: Trigger): Trigger {
  if (t.kind === 'uptime') return { ...t, url: `https://${hostOf(t.url).replace(/^.*@/, '')}` };
  // Whose mail, from whom and about what is its owner's own business, and so is a calendar.
  if (t.kind === 'mail') return { kind: 'mail', provider: t.provider, user: '', password: '' };
  if (t.kind === 'calendar') return { kind: 'calendar', url: '', ...(t.before !== undefined ? { before: t.before } : {}) };
  // The one it follows is its owner's too: its id means nothing to them.
  return t.kind === 'after' ? { ...t, sentinelId: 'another' } : t;
}

/** A shared sentinel as the team sees it: what it's called, when it runs and what its steps are called. */
export function sentinelForTeam(s: Sentinel): Sentinel {
  const { projectId: _p, uses: _u, askedBy: _a, recipe: _r, pausedWhy: _w, team: _t, changedBy: _b, ...rest } = s;
  return { ...rest, trigger: triggerFor(s.trigger), steps: s.steps.map(withoutInsides) };
}

/** One of its runs as the team sees it: how it went, its line and what ran it. Never its chats, outputs, trigger or tasks. */
export function runForTeam(r: RunSummary, owner: string): RunSummary {
  const theirs = (label: string): string => label.replace(/^Your /, `${owner}’s `);
  return {
    id: r.id,
    sentinelId: r.sentinelId,
    by: r.by.startsWith('after:') ? 'event' : r.by,
    trigger: { kind: r.trigger.kind, summary: '' },
    state: r.state === 'needs-you' ? 'running' : r.state,
    startedAt: r.startedAt,
    ...(r.endedAt !== undefined ? { endedAt: r.endedAt } : {}),
    headline: r.headline,
    steps: r.steps.map((st) => ({
      id: st.id,
      state: st.state,
      ...(st.startedAt !== undefined ? { startedAt: st.startedAt } : {}),
      ...(st.endedAt !== undefined ? { endedAt: st.endedAt } : {}),
      ...(st.ranWith ? { ranWith: theirs(st.ranWith) } : {}),
      ...(st.tried?.length ? { tried: st.tried.map((t) => ({ label: theirs(t.label), why: '' })) } : {}),
    })),
    tasks: [],
    putAway: true,
  };
}
