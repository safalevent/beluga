import type { Issue } from '@beluga/core/board/model.js';
import type { RunsWith } from '@beluga/shared/factory.js';
import type { Place } from '@beluga/shared/places.js';

/**
 * Where a board task runs (BLG-1666), as the Mac's board shows it: Start's place (Run New Work On
 * by default), the start's `place` and `runsWith`, the line on a task that runs elsewhere, and
 * where Move To can take it. Browser-safe: no React.
 */

/** The place Start uses: Run New Work On when it names a place that's there (Best Available and gone ones: here). */
export function startPlace(runOn: string | undefined, places: readonly Place[]): Place | undefined {
  if (!runOn || runOn === 'here' || runOn === 'best') return undefined;
  return places.find((p) => p.id === runOn && p.kind !== 'here');
}

/** board.start's place options for `place` (none: here); a factory's Runs With is your pick there. */
export function placeOpts(place: Place | undefined, runsWith: (factoryId: string) => RunsWith | undefined): { place?: string; runsWith?: RunsWith } {
  if (!place || place.kind === 'here') return {};
  const rw = place.factoryId ? runsWith(place.factoryId) : undefined;
  return { place: place.id, ...(rw ? { runsWith: rw } : {}) };
}

/** "Runs on lucebox · qwen3-coder", "Moving to lucebox…"; none: it runs here. */
export function runsOnLine(issue: Pick<Issue, 'runsOn'>): string | undefined {
  const on = issue.runsOn;
  if (!on) return undefined;
  if (on.state === 'moving') return on.worktree ? `Moving here from ${on.name}…` : `Moving to ${on.name}…`;
  return `Runs on ${on.name}${on.model ? ` · ${on.model}` : ''}`;
}

/** Where Move To can take a task: here when it runs elsewhere, every other online place when it has work to move. */
export function moveTargets(issue: Pick<Issue, 'runsOn'>, hasWorktreeHere: boolean, places: readonly Place[]): Place[] {
  if (issue.runsOn?.state === 'moving') return [];
  if (!issue.runsOn && !hasWorktreeHere) return [];
  return places.filter((p) => p.online && (p.kind === 'here' ? Boolean(issue.runsOn) : p.id !== issue.runsOn?.place));
}
