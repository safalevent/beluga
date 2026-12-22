import type { AgentRef } from '../../protocol.js';
import type { Issue } from '../board/model.js';
import type { BoardWork } from '../board/work.js';
import type { Store } from '../store.js';
import type { MilestoneAgent, MilestoneAlong } from './model.js';
import type { Plans } from './plans.js';

/**
 * A milestone's worktrees in its other repos (BLG-1184): exactly one per repo (BLG-1715). Making
 * one takes seconds to minutes, and every change meanwhile has the pilot look at the plan again:
 * - one being made is waited for, never made a second time;
 * - its id is on the run (`making`) before it's made, so a try after a failure or a restart takes
 *   the one that got made instead of making another;
 * - it's on the run, linked to its tasks, before the agent is told of them.
 */

export interface AlongDeps {
  readonly store: Store;
  readonly plans: Plans;
  readonly work: BoardWork;
}

export interface AlongWork {
  /** The board tasks it's for, and their ids in the plan. */
  readonly tasks: ReadonlyArray<{ readonly id: string; readonly issue: string }>;
  /** Its name (the agent's own worktree's). */
  readonly name: string;
  readonly agent?: AgentRef | undefined;
  /** What it starts from (undefined: main), worked out only when it has to be made. */
  readonly base: () => Promise<string | undefined>;
  /** Once it's there, before it's on the run. */
  readonly ready?: (dir: string) => Promise<void>;
}

/** The repo a milestone's agent has its own worktree in: its first task's. */
export const homeOf = (agent: MilestoneAgent, tasks: ReadonlyArray<{ readonly task: { readonly id: string }; readonly issue?: Issue }>): string | undefined => tasks.find((t) => t.task.id === agent.tasks[0])?.issue?.projectId;

/** Whether a task is with the agent, in a worktree of its own repo (one in another repo can't do it). */
export function placed(agent: MilestoneAgent, issue: Issue, home: string | undefined): boolean {
  if (home === undefined || issue.projectId === home) return issue.worktrees.some((w) => w === agent.worktree || agent.along?.some((a) => a.worktree === w));
  return Boolean(agent.along?.some((a) => a.project === issue.projectId && issue.worktrees.includes(a.worktree)));
}

export class MilestoneAlongs {
  private readonly making = new Map<string, Promise<void>>();

  constructor(private readonly deps: AlongDeps) {}

  /** One is being made for this milestone now. */
  busy(planId: string, milestone: string): boolean {
    return [...this.making.keys()].some((k) => k.startsWith(`${planId}:${milestone}:`));
  }

  /** The milestone's worktree in a repo, on its run and linked to these tasks: made when there's none (the one being made is waited for). */
  ensure(planId: string, milestone: string, project: string, work: AlongWork): Promise<void> {
    const key = `${planId}:${milestone}:${project}`;
    const running = this.making.get(key);
    if (running) return running;
    const job = this.make(planId, milestone, project, work).finally(() => this.making.delete(key));
    this.making.set(key, job);
    return job;
  }

  private agent(planId: string, milestone: string): MilestoneAgent | undefined {
    return this.deps.plans.get(planId)?.runs[milestone]?.agent;
  }

  private async make(planId: string, milestone: string, project: string, work: AlongWork): Promise<void> {
    const agent = this.agent(planId, milestone);
    if (!agent) throw new Error('its agent is gone');
    const issues = work.tasks.map((t) => t.issue);
    const asked = agent.making?.[project];
    const id = asked ?? this.deps.work.newWorktreeId();
    if (!asked) this.deps.plans.setAgent(planId, milestone, { ...agent, making: { ...agent.making, [project]: id } });
    // Made before, and not on the run: the try failed after it, or Beluga stopped.
    const there = asked ? this.deps.store.getState().projects.find((p) => p.id === project)?.workspaces.find((w) => w.id === id && !w.archived && !w.pending) : undefined;
    let ws = there;
    if (ws) for (const issue of issues) this.deps.work.linkShared(issue, ws);
    else {
      const base = await work.base();
      ws = await this.deps.work.startShared(issues, work.name, { quiet: true, id, begin: false, ...(asked ? { resume: true } : {}), ...(base ? { base } : {}), ...(work.agent ? { agent: work.agent } : {}) });
    }
    await work.ready?.(ws.path);
    this.record(planId, milestone, agent.worktree, { project, worktree: ws.id, ...(ws.branch ? { branch: ws.branch } : {}) }, work.tasks.map((t) => t.id));
  }

  /** On the run as it is now (it may have changed meanwhile). */
  private record(planId: string, milestone: string, worktree: string, along: MilestoneAlong, tasks: readonly string[]): void {
    const now = this.agent(planId, milestone);
    if (now?.worktree !== worktree) throw new Error('its agent was replaced meanwhile');
    const { making, ...rest } = now;
    const left = Object.fromEntries(Object.entries(making ?? {}).filter(([p]) => p !== along.project));
    this.deps.plans.setAgent(planId, milestone, { ...rest, tasks: [...new Set([...now.tasks, ...tasks])], along: [...(now.along ?? []), along], ...(Object.keys(left).length ? { making: left } : {}) });
  }
}
