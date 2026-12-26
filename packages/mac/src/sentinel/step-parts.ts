import type { Dashboard, Tile } from '@beluga/core/sentinel/dashboard-model.js';
import { OUTPUT_STEP_KINDS } from '@beluga/core/sentinel/dashboard-model.js';
import { metricName } from '@beluga/core/sentinel/metrics.js';
import type { Sentinel, Step } from '@beluga/core/sentinel/model.js';
import type { Args } from '@beluga/ipc/api.js';

/**
 * Between a pipeline and the dashboards (docs/sentinel.md §10): what a step can show there, where it
 * shows now, and the way back from a tile to its step. Pure.
 */

export type NewTile = Args<'dashboard.addTile'>[1];

const TILE_OF = { number: 'number', series: 'series', rows: 'table', output: 'output' } as const;

/** The tiles that show a step: what it said last, or each number it keeps. None: it has nothing to show. */
export function tilesOfStep(sentinelId: string, step: Step): NewTile[] {
  if (OUTPUT_STEP_KINDS.has(step.kind)) return [{ kind: 'output', step: { sentinelId, stepId: step.id }, width: 3 }];
  if (step.kind !== 'measure') return [];
  return step.metrics.map((m): NewTile => {
    const kind = TILE_OF[m.kind ?? 'number'];
    const metric = { sentinelId, metric: metricName(m.name) };
    return kind === 'series' ? { kind, metrics: [metric], width: 3 } : { kind, metric, width: kind === 'number' ? 1 : 3 };
  });
}

/** Whether a tile shows this step. */
export function showsStep(tile: Tile, sentinelId: string, step: Step): boolean {
  if (tile.step) return tile.step.sentinelId === sentinelId && tile.step.stepId === step.id;
  if (step.kind !== 'measure') return false;
  const kept = new Set(step.metrics.map((m) => metricName(m.name)));
  return [tile.metric, ...(tile.metrics ?? [])].some((m) => m?.sentinelId === sentinelId && kept.has(m.metric));
}

/** The dashboards a step shows on. */
export const dashboardsOfStep = (dashboards: readonly Dashboard[], sentinelId: string, step: Step): Dashboard[] => dashboards.filter((d) => d.tiles.some((t) => showsStep(t, sentinelId, step)));

/** The step a tile shows, in its sentinel's pipeline. */
export const stepOfTile = (tile: Tile, item: Sentinel): Step | undefined => item.steps.find((st) => showsStep(tile, item.id, st));

/** Steps that work in a project of their choice. */
export const picksProject = (step: Step): boolean => step.kind === 'pr' || step.kind === 'merge' || step.kind === 'http' || (step.kind === 'claude' && step.where !== 'mac') || (step.kind === 'script' && step.cwd === 'project') || (step.kind === 'measure' && step.from === 'source');

/** Every project a sentinel works in here: its own, then its steps'. */
export function projectsOf(item: Pick<Sentinel, 'projectId' | 'steps'>, projects: ReadonlyArray<{ readonly id: string; readonly name: string; readonly origin?: string | undefined }>): string[] {
  const own = item.steps.flatMap((st) => (st.in ? (projects.find((p) => (st.in!.origin ? p.origin === st.in!.origin : p.name === st.in!.name)) ?? projects.find((p) => p.name === st.in!.name))?.id ?? [] : []));
  return [...new Set([...(item.projectId ? [item.projectId] : []), ...own])];
}

/** The step a page opens on (a tile's way back), read once. */
let wanted: { readonly sentinelId: string; readonly stepId: string } | undefined;
export const goToStep = (sentinelId: string, stepId: string): void => void (wanted = { sentinelId, stepId });
/** Whether a step was asked for, still to be read. */
export const wantsStep = (sentinelId: string): boolean => wanted?.sentinelId === sentinelId;
export function takeStep(sentinelId: string): string | undefined {
  const id = wanted?.sentinelId === sentinelId ? wanted.stepId : undefined;
  if (id) wanted = undefined;
  return id;
}
