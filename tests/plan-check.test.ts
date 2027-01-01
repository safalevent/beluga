import { describe, expect, it } from 'vitest';
import type { Issue } from '../src/core/board/model.js';
import type { MilestoneView, PlanView, TaskView } from '../src/core/plans/progress.js';
import { checkInputs, checkedBranch, suiteRunOf } from '../src/core/plans/prompt.js';

/** B2-125: a milestone's check goes cheap first, stops at a failure, and a re-check repeats only what it must. */

const HEAD = '3f2a9c1d7e5b4a6f8c0d2e4f6a8b0c1d2e3f4a5b';
const OTHER = '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d';
const record = (commit: string, exit = 0): string => `commit: ${commit}\ncommand: npx vitest run\ncounts: 812 passed, 0 failed\nexit: ${exit}`;

const issue = (key: string, more: Partial<Issue> = {}): Issue => ({ key, projectId: 'api', brief: {}, proof: [], activity: [], ...more }) as unknown as Issue;
const task = (id: string, i: Issue): TaskView => ({ task: { id, title: id, acceptance: [], blockedBy: [] }, milestoneId: 'm0', state: 'review', waitsOn: [], issue: i }) as unknown as TaskView;
const milestone = (index: number, tasks: TaskView[], run: MilestoneView['run'] = {}): MilestoneView =>
  ({ milestone: { id: `m${index}`, title: `M${index}`, criteria: ['works'], tasks: [] }, index, state: 'checking', tasks, finished: tasks.length, total: tasks.length, autonomy: 'autopilot', run, dependsOn: [] }) as unknown as MilestoneView;
const view = (testsAt: 'milestone' | 'end', milestones: MilestoneView[]): PlanView => ({ plan: { testsAt }, milestones, open: [], ready: [], active: [], done: 0, total: 0 }) as unknown as PlanView;

describe('a suite run recorded on a task', () => {
  it('is read from a note with its commit, command, counts and exit code', () => {
    expect(suiteRunOf('K-1', record(HEAD))).toEqual({ task: 'K-1', commit: HEAD, command: 'npx vitest run', counts: '812 passed, 0 failed', exit: 0 });
    expect(suiteRunOf('K-1', 'All tests pass, trust me')).toBeUndefined();
    expect(suiteRunOf('K-1', 'commit: not-a-sha\ncommand: x\nexit: 0')).toBeUndefined();
  });

  it('is given to the check only when its commit is the one checked; another commit’s is ignored', () => {
    const activity = [
      { id: 'a1', kind: 'note', text: 'left a note', body: record(HEAD.slice(0, 10)) },
      { id: 'a2', kind: 'note', text: 'left a note', body: record(OTHER) },
    ];
    const m = milestone(0, [task('a', issue('K-1', { activity } as unknown as Partial<Issue>))]);
    const v = view('milestone', [m]);
    expect(checkInputs(v, m, HEAD).runs.map((r) => r.commit)).toEqual([HEAD.slice(0, 10)]);
    expect(checkInputs(v, m, OTHER).runs.map((r) => r.commit)).toEqual([OTHER]);
    // No commit known (several branches to combine): no record counts.
    expect(checkInputs(v, m).runs).toEqual([]);
  });

  it('the commit checked is the one branch the milestone’s work is on', () => {
    const one = milestone(0, [task('a', issue('K-1', { branch: 'beluga/k-1' })), task('b', issue('K-2', { branch: 'beluga/k-1' }))]);
    expect(checkedBranch(one)).toEqual({ projectId: 'api', branch: 'beluga/k-1' });
    const two = milestone(0, [task('a', issue('K-1', { branch: 'beluga/k-1' })), task('b', issue('K-2', { branch: 'beluga/k-2' }))]);
    expect(checkedBranch(two)).toBeUndefined();
    const agent = milestone(0, [task('a', issue('K-1', { branch: 'beluga/k-1' })), task('b', issue('K-2', { branch: 'beluga/k-2' }))], { agent: { worktree: 'w1', branch: 'beluga/m0', at: 0, tasks: ['a', 'b'] } });
    expect(checkedBranch(agent)).toEqual({ projectId: 'api', branch: 'beluga/m0' });
  });
});

