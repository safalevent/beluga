/**
 * Commands a chat ran on another place (run_on_place), as its Info panel lists them: the newest one
 * for each worktree and place, and the copy it left there. Browser-safe: types and words only.
 */

export type PlaceRunState = 'running' | 'passed' | 'failed' | 'timed-out' | 'no-answer';

export interface PlaceRun {
  /** One for each worktree and place: a rerun takes its row. */
  readonly id: string;
  /** The chat (or worktree) that asked, and its name then. */
  readonly workspaceId: string;
  readonly name: string;
  /** The worktree that was copied. */
  readonly source: string;
  readonly placeId: string;
  readonly place: string;
  readonly command: string;
  readonly state: PlaceRunState;
  readonly at: number;
  /** The copy there. `until`: when a warm one goes by itself. */
  readonly copy?: { readonly id: string; readonly state: 'warm' | 'kept'; readonly until?: number };
  /** Its chat was archived or deleted here, and the kept copy is still there: asked about. */
  readonly leftAt?: number;
}

export interface PlaceRunsSlice {
  /** Left out by an older daemon. */
  readonly placeRuns?: readonly PlaceRun[];
}

/** The copy, while it is still there. */
export const copyNow = (run: PlaceRun, now: number): PlaceRun['copy'] => (run.copy && (run.copy.until === undefined || run.copy.until > now) ? run.copy : undefined);

const SAID: Readonly<Record<PlaceRunState, string>> = { running: 'Running', passed: 'Passed', failed: 'Failed', 'timed-out': 'Timed out', 'no-answer': 'No result' };

/** "Passed · copy ready for a rerun for 42 min". */
export function placeRunWords(run: PlaceRun, now: number): string {
  const copy = run.state === 'running' ? undefined : copyNow(run, now);
  const left = copy?.state === 'kept' ? 'copy kept' : copy?.until !== undefined ? `copy ready for a rerun for ${Math.max(1, Math.round((copy.until - now) / 60_000))} min` : undefined;
  return [SAID[run.state], left].filter(Boolean).join(' · ');
}
