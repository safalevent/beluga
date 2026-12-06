import { ProjectIcon } from '../components/ProjectIcon.js';
import { useApp } from '../lib/beluga.js';
import p from './plans.module.css';

/**
 * The project a plan's task runs in, when it isn't the plan's own (BLG-1185: a plan across
 * projects): its icon and name. Nothing for a task in the plan's own project.
 */
export function TaskProjectChip({ project }: { project: string | undefined }) {
  const name = useApp((s) => (project ? s.projects.find((x) => x.id === project)?.name : undefined));
  if (!project || !name) return null;
  return (
    <span className={p.projectChip} title={`Runs in ${name}`}>
      <ProjectIcon id={project} name={name} size={12} />
      <span>{name}</span>
    </span>
  );
}
