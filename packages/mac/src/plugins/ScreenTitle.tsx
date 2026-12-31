import type { AppState } from '@beluga/core/store.js';
import type { ManifestScreen } from '@beluga/plugins/manifest.js';
import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { useActions } from '../lib/actions.js';
import s from './plugins.module.css';

/** The project of a plugin's screen that has the window to itself, in the toolbar: a click picks another (beside the sidebar, its list does that). */
export function ScreenProject({ plugin, screen, project, projects }: { plugin: string; screen: ManifestScreen; project: { readonly id: string; readonly name: string }; projects: AppState['projects'] }) {
  const actions = useActions();
  return (
    <ActionsDropdown
      align="start"
      items={projects
        .filter((p) => p.root && !p.error)
        .map((p) => ({ label: p.name, mark: <ProjectIcon id={p.id} name={p.name} size={16} />, checked: p.id === project.id, onSelect: () => actions.run({ type: 'view', view: { kind: 'plugin', plugin, screen: screen.id, projectId: p.id } }) }))}
    >
      <button type="button" className={s.project} aria-label={`Project: ${project.name}`}>
        <ProjectIcon id={project.id} name={project.name} size={18} />
        <span translate="no">{project.name}</span>
        <Icon name="chevronDown" size={10} />
      </button>
    </ActionsDropdown>
  );
}
