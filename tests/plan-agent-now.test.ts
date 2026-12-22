import { describe, expect, it } from 'vitest';
import type { BoardState, Issue } from '../src/core/board/model.js';
import { normalizeBody } from '../src/core/plans/edit.js';
import type { Plan } from '../src/core/plans/model.js';
import { type Live, NOBODY_LIVE, planView } from '../src/core/plans/progress.js';

/** BLG-688: a milestone's agent at work shows on the plan, even between tasks when no card is lit. */

const body = normalizeBody({
  title: 'Serve it',
  goal: 'g',
  milestones: [
    {
      id: 'docs',
      title: 'README and guide',
      criteria: ['works'],
      tasks: [
        { id: 'readme', title: 'README' },
        { id: 'guide', title: 'Guide' },
        { id: 'vm', title: 'Walk the docs on a VM', blockedBy: ['readme', 'guide'] },
      ],
    },
  ],
});
const withIssues = (b: typeof body): typeof body => ({ ...b, milestones: b.milestones.map((m) => ({ ...m, tasks: m.tasks.map((t) => ({ ...t, issueId: `i-${t.id}` })) })) });
const issue = (id: string, key: string, status: Issue['status'], worktrees: string[] = []): Issue => ({ id: `i-${id}`, key, title: id, status, worktrees, blockedBy: [], brief: {} }) as unknown as Issue;
const board = (issues: Issue[]): BoardState => ({ enabled: true, issues, projects: {}, autoTasks: false });
const plan = (): Plan => ({ id: 'p', defaultProject: 'x', perRepo: true, home: 'ws:h', status: 'active', body: withIssues(body), draftRev: 1, autonomy: 'gated', maxParallel: 3, testsAt: 'milestone', paused: false, runs: { docs: { agent: { worktree: 'w1', at: 100, tasks: ['readme', 'guide', 'vm'] } } }, activity: [], createdAt: 0, updatedAt: 0 });
const busyIn = (channel: string, step?: string): Live => ({
  busy: (c) => c === channel,
  asking: () => false,
  run: (c) => (c === channel ? { requestId: 'r', status: 'started', ts: 1000, lastAt: 2000, text: '', ...(step ? { step, stepAt: 2000 } : {}) } : undefined),
});

describe('a task another worktree carries', () => {
  // Claude moved it to In Progress from the milestone's worktree before the plan linked it there:
  // the board says that worktree carries it (carriedBy), and it has none of its own.
  const carried = (extra: Partial<Issue> = {}): Issue => ({ ...issue('guide', 'SHP-217', 'in_progress'), carriedBy: 'w1', ...extra }) as Issue;
  const view = (i: Issue, live: Live) => planView(plan(), board([issue('readme', 'BLG-660', 'in_review', ['w1']), i, issue('vm', 'BLG-662', 'todo')]), live).milestones[0]!.tasks.find((t) => t.task.id === 'guide')!;

  it('is running while the worktree carrying it works, never “stopped without finishing”', () => {
    const t = view(carried(), busyIn('ws:w1', 'Edit K1'));
    expect(t.state).toBe('running');
    expect(t.worktree).toBe('w1');
  });

  it('stopped, it names the worktree carrying it, so its agent is the one woken', () => {
    const t = view(carried(), NOBODY_LIVE);
    expect(t.state).toBe('idle');
    expect(t.worktree).toBe('w1');
  });

  it('follows a worktree of its own over the one carrying it, and the carrier once its own is gone', () => {
    expect(view(carried({ worktrees: ['w2'] }), busyIn('ws:w1')).worktree).toBe('w2');
    expect(view(carried({ worktrees: ['w2'], worktreeGone: true }), busyIn('ws:w1'))).toMatchObject({ state: 'running', worktree: 'w1' });
  });
});
