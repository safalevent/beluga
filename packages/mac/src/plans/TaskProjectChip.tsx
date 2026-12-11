import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import type { Plan } from '@beluga/core/plans/model.js';
import type { TaskView } from '@beluga/core/plans/progress.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { useApp } from '../lib/beluga.js';
import { usePlanActions } from './use-plans.js';
import p from './plans.module.css';

/**
 * The project a plan's task runs in (BLG-1185): its icon and name, or that it has none yet (the
 * plan can't be approved until it does). `show`: see tasksSayProject; a plan in one project says nothing.
 */
export function TaskProjectChip({ project, show }: { project: string | undefined; show: boolean }) {
  const name = useApp((s) => (project ? s.projects.find((x) => x.id === project)?.name : undefined));
  if (!show) return null;
  if (!project)
    return (
      <span className={p.projectChip} data-missing title="Pick where this task runs (Runs In, in its ••• menu), then approve the plan">
        <Icon name="alert" size={11} />
        <span>No project yet</span>
      </span>
    );
  if (!name) return null;
  return (
    <span className={p.projectChip} title={`Runs in ${name}`}>
      <ProjectIcon id={project} name={name} size={12} />
      <span>{name}</span>
    </span>
  );
}

/** Where a task could run, to pick from: your projects, the one it has marked. None once it started. */
export function useRunsIn(plan: Plan, t: TaskView): readonly ActionItem[] {
  const { api, act } = usePlanActions();
  const projects = useApp((s) => s.projects);
  if (t.state !== 'draft' && t.state !== 'ready' && t.state !== 'blocked' && t.state !== 'later') return [];
  return projects
    .filter((x) => x.root && !x.error)
    .map((x) => ({ label: x.name, checked: x.id === t.task.project, onSelect: () => void act(() => api.edit(plan.id, [{ op: 'update_task', id: t.task.id, patch: { project: x.id } }])) }));
}

/** On a task with no project yet: your projects, to pick where it runs. */
export function PickProjectChip({ items }: { items: readonly ActionItem[] }) {
  return (
    <ActionsDropdown items={items}>
      <button type="button" className={p.projectChip} data-missing aria-label="Pick a project for this task" title="This task has no project to run in yet: pick one, then approve the plan">
        <Icon name="alert" size={11} />
        <span>Pick a Project</span>
        <Icon name="chevronDown" size={9} />
      </button>
    </ActionsDropdown>
  );
}
