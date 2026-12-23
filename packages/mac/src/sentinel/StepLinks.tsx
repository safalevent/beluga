import type { Sentinel, Step } from '@beluga/core/sentinel/model.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { Icon } from '../components/Icon.js';
import { Select } from '../components/Select.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp } from '../lib/beluga.js';
import { dashboardsOfStep, picksProject, tilesOfStep } from './step-parts.js';
import { useStepModels } from './StepModels.js';
import { useSentinelActions } from './use-sentinel.js';
import s from './sentinel.module.css';

/** What a step in the pipeline is linked to: the project it works in, the model that does it, and the dashboards that show it. */

/** Shows a step on a dashboard, one tile for each thing it has; its menu's rows. */
export function useShowOn(item: Sentinel, step: Step): readonly ActionItem[] {
  const api = useApi();
  const a = useSentinelActions();
  const dashboards = useApp((st) => st.sentinel.dashboards) ?? [];
  const tiles = tilesOfStep(item.id, step);
  if (!tiles.length) return [];
  const on = new Set(dashboardsOfStep(dashboards, item.id, step).map((d) => d.id));
  const add = (id: string, name: string): Promise<unknown> =>
    a.act(async () => {
      for (const t of tiles) await api.dashboard.addTile(id, t);
    }, `“${step.name}” shows on ${name}`);
  return [
    ...dashboards.map((d): ActionItem => ({ label: d.name, icon: 'gauge', checked: on.has(d.id), disabled: on.has(d.id), onSelect: () => void add(d.id, d.name) })),
    { label: 'New Dashboard', icon: 'plus', separate: true, onSelect: () => void a.act(() => api.dashboard.create(item.name.slice(0, 60))).then((d) => d && add(d.id, d.name)) },
  ];
}

/** The quiet marks at the end of a step's row. The dashboards are the way out of the pipeline: a click goes there. */
export function StepLinks({ item, step }: { item: Sentinel; step: Step }) {
  const actions = useActions();
  const projects = useApp((st) => st.projects);
  const dashboards = useApp((st) => st.sentinel.dashboards) ?? [];
  const on = dashboardsOfStep(dashboards, item.id, step);
  const showOn = useShowOn(item, step);
  const project = step.in && projects.find((p) => p.name === step.in!.name);
  return (
    <span className={s.links}>
      {step.in ? (
        <span className={s.link} title={`Works in ${step.in.name}`}>
          {project ? <ProjectIcon id={project.id} name={project.name} size={12} /> : <Icon name="folder" size={11} />}
          {step.in.name}
        </span>
      ) : null}
      {step.kind === 'claude' ? <ModelLink item={item} step={step} /> : null}
      {on.map((d) => (
        <button key={d.id} type="button" className={s.link} data-shows-on={d.name} title={`Its output shows on ${d.name}`} onClick={() => actions.run({ type: 'view', view: { kind: 'dashboard', id: d.id } })}>
          <Icon name="gauge" size={11} />
          {d.name}
        </button>
      ))}
      {!on.length && showOn.length ? (
        <ActionsDropdown items={showOn}>
          <button type="button" className={s.linkAdd} aria-label={`Show “${step.name}” on a dashboard`} title="Show its output on a dashboard">
            <Icon name="gauge" size={11} />
            Show on…
          </button>
        </ActionsDropdown>
      ) : null}
    </span>
  );
}

function ModelLink({ item, step }: { item: Sentinel; step: Extract<Step, { kind: 'claude' }> }) {
  const { entries, valueOf } = useStepModels(item);
  const value = valueOf(step);
  const more = step.fallbacks?.length ?? 0;
  // Its default says nothing on the row: only a model you picked does.
  if (!value && !more) return null;
  const option = entries.flatMap((e) => ('options' in e ? e.options : [e])).find((o) => o.value === value);
  const label = value ? (option?.short ?? option?.label ?? step.model ?? step.runtime ?? '') : 'Your agent';
  return (
    <span className={s.link} title={more ? `${label}, then ${more === 1 ? 'one fallback' : `${more} fallbacks`} when it can’t run` : label}>
      {label}
      {more ? <span className={s.linkMore}>+{more}</span> : null}
    </span>
  );
}

/** The project a step works in: the sentinel's, or one of its own. */
export function StepProjectField({ item, step, change }: { item: Sentinel; step: Step; change: (patch: Partial<Step>) => void }) {
  const all = useApp((st) => st.projects);
  if (!picksProject(step)) return null;
  const projects = all.filter((p) => p.root && !p.error);
  const own = projects.find((p) => p.id === item.projectId)?.name ?? item.from?.project;
  const at = step.in;
  const here = at && projects.find((p) => p.name === at.name);
  return (
    <div className={s.controlRow}>
      <span className={s.controlLabel}>Project</span>
      <Select
        label="Project this step works in"
        size="small"
        value={at?.name ?? ''}
        options={[
          { value: '', label: own ? `${own}, as the sentinel` : 'None' },
          ...projects.map((p) => ({ value: p.name, label: p.name })),
          // One this computer lacks (it may be on the factory): still what it says.
          ...(at && !here ? [{ value: at.name, label: at.name, description: 'Not on this computer' }] : []),
        ]}
        onChange={(name) => {
          const p = projects.find((x) => x.name === name);
          change({ in: p ? { name: p.name, ...(p.origin ? { origin: p.origin } : {}) } : undefined });
        }}
      />
    </div>
  );
}
