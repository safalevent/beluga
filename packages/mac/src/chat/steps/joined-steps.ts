// Relative paths (not @beluga/…) so the unit tests at the repo root can load this model too.
import type { MoveNote } from '../../../../../src/shared/joined-turns.js';
import type { StepSummary } from '../../../../../src/shared/steps.js';

/** The steps of a turn made of several runs (shared/joined-turns.ts), as one list. */

/** A line of Beluga's among the steps: nothing to open. */
const NOTE = 'note:';
export const isNote = (step: Pick<StepSummary, 'id'>): boolean => step.id.startsWith(NOTE);

/** `work_in_project` gives it the branch icon of the step it goes with. */
const noteStep = (n: MoveNote): StepSummary => ({ id: `${NOTE}${n.id}`, kind: 'tool', tool: 'work_in_project', title: n.text, label: n.text, doing: n.text, status: 'done', startedAt: n.ts, endedAt: n.ts });

/**
 * The steps with Beluga's lines where they were said. One said while the last step still runs waits
 * for it to end, so the step the agent is on stays the last row.
 */
export function withNotes(steps: readonly StepSummary[], notes: readonly MoveNote[]): StepSummary[] {
  const out = [...steps];
  const last = steps.at(-1);
  for (const n of notes) {
    if (last?.status === 'running' && !last.id.startsWith('line-') && last.startedAt <= n.ts) continue;
    const at = out.findIndex((x) => x.startedAt > n.ts);
    out.splice(at < 0 ? out.length : at, 0, noteStep(n));
  }
  return out;
}

export interface RunSteps {
  /** Every run's steps with details, in order (undefined: none are known). */
  readonly steps: readonly StepSummary[] | undefined;
  /** The same, by run (undefined: that run's aren't known, so its one-line steps stand in). */
  readonly byRun: readonly (readonly StepSummary[] | undefined)[];
  /** Where a step whose id changed here is kept: its run, and its id there. */
  readonly whose: ReadonlyMap<string, { readonly run: string; readonly id: string }>;
}

/** Ids are only sure to differ within a run (thinking is always "think-1", "think-2"…): one an earlier run has too gets the run's number, so no two rows share an id. */
export function stepsOfRuns(runs: readonly { readonly id: string }[], earlier: ReadonlyMap<string, readonly StepSummary[]>, last: readonly StepSummary[] | undefined): RunSteps {
  const whose = new Map<string, { run: string; id: string }>();
  const byRun = runs.map((run, r) => {
    const steps = r === runs.length - 1 ? last : earlier.get(run.id);
    if (runs.length === 1) return steps;
    return steps?.map((x) => {
      const id = whose.has(x.id) || (r > 0 && x.kind === 'thinking') ? `run${r}-${x.id}` : x.id;
      whose.set(id, { run: run.id, id: x.id });
      return id === x.id ? x : { ...x, id };
    });
  });
  return { steps: runs.length === 1 ? last : byRun.some(Boolean) ? byRun.flatMap((x) => x ?? []) : undefined, byRun, whose };
}
