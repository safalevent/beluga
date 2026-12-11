import type { PlanView, TaskView } from '@beluga/core/plans/progress.js';
import { planAgentsQuiet, taskAgentSeen, taskAgentWords } from '@beluga/core/plans/task-agent.js';
import { runtimeMark } from '@beluga/shared/agent-marks.js';
import type { AgentRef } from '@beluga/protocol.js';
import { useCallback, useMemo } from 'react';
import { Icon } from '../components/Icon.js';
import { useApp } from '../lib/beluga.js';
import p from './plans.module.css';

/**
 * A plan's task card names its agent and model (the canvas and the outline, one line each there):
 * its worktree's once it's at work, else who will work it (`plan`: the outline; the canvas passes
 * none and shows it once at work). Data: src/core/plans/task-agent.ts.
 */
export function TaskAgentChip({ plan, t, quiet }: { plan?: { readonly agent?: AgentRef }; t: TaskView; quiet?: boolean }) {
  const projects = useApp((s) => s.projects);
  const projectAgents = useApp((s) => s.prefs.projectAgents);
  if (quiet) return null;
  const seen = taskAgentSeen(plan, t, { projects, prefs: { ...(projectAgents ? { projectAgents } : {}) } });
  if (!seen.agent) return null;
  const words = taskAgentWords(seen.agent);
  return (
    <span className={p.taskAgent} data-ran={seen.ran ? 'yes' : 'no'} title={seen.ran ? `At work on it: ${words}` : `Will work on it: ${words}`}>
      <Icon name={runtimeMark(seen.agent.runtime)} size={10} />
      <span>{words}</span>
    </span>
  );
}

/**
 * The words the canvas's chip shows for a task (none: no chip), so the plan canvas can size its
 * cards for them (taskWidth in plans/plan-layout.ts). The canvas's chip: only a task at work.
 */
export function useTaskAgentWords(quiet: boolean): (t: TaskView) => string | undefined {
  const projects = useApp((s) => s.projects);
  const projectAgents = useApp((s) => s.prefs.projectAgents);
  return useCallback(
    (t: TaskView) => {
      if (quiet) return undefined;
      const seen = taskAgentSeen(undefined, t, { projects, prefs: { ...(projectAgents ? { projectAgents } : {}) } });
      return seen.agent ? taskAgentWords(seen.agent) : undefined;
    },
    [projects, projectAgents, quiet],
  );
}

/** Every task is on the planning chat's agent, so no card names one (planAgentsQuiet in src/core/plans/task-agent.ts). */
export function usePlanAgentsQuiet(view: PlanView): boolean {
  const projects = useApp((s) => s.projects);
  const projectAgents = useApp((s) => s.prefs.projectAgents);
  return useMemo(
    () => planAgentsQuiet(view.plan, view.milestones.flatMap((m) => m.tasks), { projects, prefs: { ...(projectAgents ? { projectAgents } : {}) } }),
    [view, projects, projectAgents],
  );
}
