import { useContext } from 'react';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import strip from '../chat/pr-strip.module.css';
import { Button } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { InPlugin } from './code-refs.js';
import { PlaceIcon } from './PluginIcon.js';
import { usePlugin } from './use-plugins.js';

/** What a chat a plugin started is marked with (src/external/plugin-line.ts pluginAgentId). */
export const PLUGIN_AGENT = 'plugin:';

/** Above a chat a plugin started: which one, and the way back to its page. In the plugin's own page there is nothing to say. */
export function PluginStrip({ workspaceId }: { workspaceId: string }) {
  const actions = useActions();
  const inside = useContext(InPlugin);
  const agent = useApp((st) => findWorkspace(st.projects, workspaceId)?.startedByAgent);
  const projectId = useApp((st) => st.projects.find((p) => p.root && p.workspaces.some((w) => w.id === workspaceId))?.id);
  const id = agent?.id.slice(PLUGIN_AGENT.length) ?? '';
  const plugin = usePlugin(id);
  if (!agent || inside) return null;
  const place = plugin?.manifest?.sidebar?.places[0];
  const screen = plugin?.manifest?.screens[0];
  return (
    <div className={strip.strip} data-driven-strip={agent.id}>
      <div className={strip.row}>
        <span className={strip.main}>
          {plugin ? <PlaceIcon plugin={plugin} icon={place?.icon ?? 'epic'} size={14} /> : null}
          <span className={strip.title}>
            Started by {agent.name}
            {plugin ? null : ' · this plugin is off'}
          </span>
        </span>
        {screen ? (
          <Button size="small" onClick={() => actions.run({ type: 'view', view: { kind: 'plugin', plugin: id, screen: screen.id, ...(screen.per === 'project' && projectId ? { projectId } : {}) } })}>
            Open {agent.name}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
