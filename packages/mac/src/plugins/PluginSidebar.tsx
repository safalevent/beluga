import { useState } from 'react';
import type { ManifestPlace, ManifestScreen, OwnPlace } from '@beluga/plugins/manifest.js';
import { type PluginView, pluginsOn } from '@beluga/plugins/model.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { Dot, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { webServed } from '../lib/boot.js';
import { sameDeep } from '../lib/stable.js';
import { Row, Section } from '../layout/sidebar-parts.js';
import { PluginFrame } from './PluginFrame.js';
import { PlaceIcon } from './PluginIcon.js';
import { usePlugins } from './use-plugins.js';
import s from './plugins.module.css';

/** The sidebar while a plugin's place is picked: its own page, or its screens and, for one per project, your projects. */
export function PluginSidebar({ plugin, place }: { plugin: PluginView; place: ManifestPlace }) {
  const screens = plugin.manifest?.screens ?? [];
  if (place.list && !webServed()) {
    return (
      <div className={s.list} data-plugin={plugin.id}>
        <PluginFrame plugin={plugin} page={place.list} title={place.label} />
      </div>
    );
  }
  const own = screens.filter((x) => x.per === 'computer');
  const per = screens.filter((x) => x.per === 'project');
  return (
    <div data-plugin={plugin.id}>
      {own.length ? (
        <Section id={`plugin:${plugin.id}`} title={plugin.name}>
          {own.map((screen) => (
            <ScreenRow key={screen.id} plugin={plugin} screen={screen} icon={place.icon} />
          ))}
        </Section>
      ) : null}
      {per.map((screen) => (
        <ProjectRows key={screen.id} plugin={plugin} screen={screen} />
      ))}
    </div>
  );
}

function ScreenRow({ plugin, screen, icon }: { plugin: PluginView; screen: ManifestScreen; icon: string }) {
  const actions = useActions();
  const selected = useApp((st) => st.view.kind === 'plugin' && st.view.plugin === plugin.id && st.view.screen === screen.id);
  return <Row icon={<PlaceIcon plugin={plugin} icon={icon} size={14} />} label={screen.title} {...(screen.subtitle ? { detail: screen.subtitle } : {})} selected={selected} aria-current={selected ? 'page' : undefined} onClick={() => actions.run({ type: 'view', view: { kind: 'plugin', plugin: plugin.id, screen: screen.id } })} />;
}

function ProjectRows({ plugin, screen }: { plugin: PluginView; screen: ManifestScreen }) {
  const actions = useActions();
  const projects = useApp((st) => st.projects.filter((p) => p.root && !p.error).map((p) => ({ id: p.id, name: p.name })), sameDeep);
  const at = useApp((st) => (st.view.kind === 'plugin' && st.view.plugin === plugin.id && st.view.screen === screen.id ? st.view.projectId : undefined));
  const running = new Set(plugin.programs.filter((p) => p.program === screen.program && p.state === 'running').map((p) => p.project));
  return (
    <Section id={`plugin:${plugin.id}/${screen.id}`} title={screen.title} count={projects.length || undefined}>
      {projects.map((p) => (
        <Row
          key={p.id}
          icon={<ProjectIcon id={p.id} name={p.name} size={16} />}
          label={<span translate="no">{p.name}</span>}
          selected={at === p.id}
          aria-current={at === p.id ? 'page' : undefined}
          trailing={running.has(p.id) ? <Dot tone="ok" /> : undefined}
          onClick={() => actions.run({ type: 'view', view: { kind: 'plugin', plugin: plugin.id, screen: screen.id, projectId: p.id } })}
        />
      ))}
    </Section>
  );
}

/** What plugins add to one of Beluga's own sidebars, at its top or bottom. */
export function PluginSections({ of, at }: { of: OwnPlace; at: 'top' | 'bottom' }) {
  const plugins = pluginsOn(usePlugins());
  if (webServed()) return null;
  return (
    <>
      {plugins.flatMap((plugin) =>
        (plugin.manifest?.sidebar?.sections ?? [])
          .filter((x) => x.in === of && x.at === at)
          .map((x) => (
            <Section key={`${plugin.id}/${x.id}`} id={`plugin:${plugin.id}#${x.id}`} title={x.title}>
              <SectionPage plugin={plugin} page={x.page} title={x.title} first={x.height} />
            </Section>
          )),
      )}
    </>
  );
}

const MAX_SECTION = 600;

function SectionPage({ plugin, page, title, first }: { plugin: PluginView; page: string; title: string; first: number }) {
  const [height, setHeight] = useState(first);
  return (
    <div className={cx(s.section)} style={{ height }} data-plugin={plugin.id}>
      <PluginFrame plugin={plugin} page={page} title={title} onHeight={(h) => setHeight(Math.min(MAX_SECTION, Math.max(24, Math.round(h))))} />
    </div>
  );
}
