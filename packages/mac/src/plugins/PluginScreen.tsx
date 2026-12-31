import { useEffect, useState } from 'react';
import type { PluginView } from '@beluga/plugins/model.js';
import type { ManifestScreen } from '@beluga/plugins/manifest.js';
import { DotMatrix } from '../components/DotMatrix.js';
import { Button } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useBeluga } from '../lib/beluga.js';
import { webServed } from '../lib/boot.js';
import { PluginFrame } from './PluginFrame.js';
import { settleInto } from '../lib/nav.js';
import { keepProject, lastProject } from './last-project.js';
import { useBuilder } from './builder.js';
import { reloadWindow, safeWindow } from './safe.js';
import { ShareStrip } from './ShareStrip.js';
import { PluginBuilder } from './PluginBuilder.js';
import { Consent } from './PluginConsent.js';
import { usePlugin, usePlugins } from './use-plugins.js';
import s from './plugins.module.css';

/** A screen of a plugin in the center: its page, or the page one of its programs serves for the project you picked. */
export function PluginScreen(props: { plugin: string; screen: string; projectId?: string | undefined }) {
  // Also one that is off or broken: its chat is how you fix it.
  const plugin = usePlugins().items.find((p) => p.id === props.plugin);
  const changing = useBuilder(props.plugin);
  if (webServed()) return <Center {...props} />;
  return (
    <div className={s.split}>
      <Center {...props} />
      {plugin && changing ? <PluginBuilder key={plugin.id} plugin={plugin} /> : null}
    </div>
  );
}

function Center({ plugin: id, screen: screenId, projectId }: { plugin: string; screen: string; projectId?: string | undefined }) {
  const plugin = usePlugin(id);
  const { home, ui } = useBeluga();
  const all = usePlugins();
  const [asking, setAsking] = useState(false);
  const screen = plugin?.manifest?.screens.find((x) => x.id === screenId);
  useEffect(() => {
    if (projectId) keepProject(id, screenId, projectId);
  }, [id, screenId, projectId]);
  if (!plugin || !screen) {
    const known = all.items.find((p) => p.id === id);
    if (safeWindow()) return <Note title="Plugins are off in this window" text="Turn them back on to see this page." action={{ label: 'Turn Back On', run: () => reloadWindow(false) }} />;
    const settings = { label: 'Open Settings', run: () => ui.patch({ settings: 'plugins' }) };
    if (!known) return <Note title="This plugin is gone" text="It is no longer in Beluga." action={settings} />;
    if (plugin) {
      const other = plugin.manifest?.screens[0];
      if (other) return <Note title="This page is gone" text={`${plugin.name} no longer has it.`} action={{ label: `Open ${other.title}`, run: () => home.store.dispatch({ type: 'view', view: { kind: 'plugin', plugin: id, screen: other.id } }) }} />;
      return <Note title={`${plugin.name} has no page of its own`} text="What it changes is in the rest of the window." />;
    }
    if (all.paused) return <Note title={`${known.name} is paused`} text="All plugins are." action={settings} />;
    if (known.status === 'broken') return <Note title={`${known.name} can’t be read`} text={known.problems.at(-1)?.text ?? 'Its folder isn’t there.'} action={settings} />;
    const more = known.status === 'asks';
    return (
      <>
        <Note title={more ? `${known.name} wants to do more` : `${known.name} is off`} text={more ? 'It changed, and waits for your yes.' : 'Turn it on to see this page.'} action={{ label: more ? 'Look…' : 'Turn On…', run: () => setAsking(true) }} />
        {asking ? <Consent plugin={known} onClose={() => setAsking(false)} /> : null}
      </>
    );
  }
  if (webServed()) return <Note title="This page opens in the Beluga app" text="Pages of plugins load from the computer they are on, so a browser can’t show them." />;
  if (screen.per === 'project' && !projectId) return <PickProject plugin={plugin} screen={screen} />;
  return (
    // Always in the same place, so the page isn't loaded again when the strip over it goes.
    <div className={s.withStrip}>
      {projectId ? <ShareStrip plugin={plugin} projectId={projectId} /> : null}
      <div className={s.screen} {...(screen.layout === 'around' ? { 'data-around-corner': '' } : {})} data-plugin={plugin.id} data-plugin-screen={screen.id}>
        <Ready key={`${screen.id}/${projectId ?? ''}`} plugin={plugin} screen={screen} projectId={projectId} />
      </div>
    </div>
  );
}

/** The project first, when it has what the screen needs; its Set Up when not. */
function Ready({ plugin, screen, projectId }: { plugin: PluginView; screen: ManifestScreen; projectId?: string | undefined }) {
  const { home } = useBeluga();
  const actions = useActions();
  const setup = projectId ? screen.setup : undefined;
  const [missing, setMissing] = useState<readonly string[] | undefined>(setup ? undefined : []);
  const [anyway, setAnyway] = useState(false);
  useEffect(() => {
    if (!setup || !projectId) return;
    let alive = true;
    const look = (): void => void home.api.plugins.missing(plugin.id, screen.id, projectId).then((m) => alive && setMissing(m as string[]), () => alive && setMissing([]));
    look();
    // The chat that sets it up writes them: this page opens by itself then.
    const timer = setInterval(() => !document.hidden && look(), 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [home, plugin.id, plugin.rev, screen.id, projectId, setup]);
  if (!missing) return null;
  if (setup && projectId && missing.length && !anyway) {
    const words = setup.prompt.replaceAll('${plugin}', plugin.dir);
    const start = async (): Promise<void> => {
      const chat = await home.api.plugins.say(plugin.id, { project: projectId }, words);
      if (chat) actions.run({ type: 'open_ws', id: chat, tab: 'chat' });
    };
    const project = home.store.getState().projects.find((p) => p.id === projectId)?.name;
    return <Note title={`Set up ${plugin.name}${project ? ` in ${project}` : ''}`} text={setup.text} says={words} action={{ label: setup.button, run: () => void start() }} second={{ label: 'Open It Anyway', run: () => setAnyway(true) }} />;
  }
  if (screen.page) return <PluginFrame plugin={plugin} page={screen.page} title={screen.title} screen={screen.id} {...(projectId ? { projectId } : {})} />;
  return <Program plugin={plugin} screen={screen} projectId={projectId} />;
}

function Program({ plugin, screen, projectId }: { plugin: PluginView; screen: ManifestScreen; projectId?: string | undefined }) {
  const { home } = useBeluga();
  const id = screen.program!;
  const per = plugin.manifest!.programs.find((p) => p.id === id)?.per === 'project' ? projectId : undefined;
  const now = plugin.programs.find((p) => p.program === id && p.project === per);
  const start = (): void => void home.api.plugins.startProgram(plugin.id, id, per).catch(() => undefined);
  // Started when the page opens, and again after a reload; one that stopped waits for your click.
  useEffect(start, [plugin.id, plugin.rev, id, per]);
  if (now?.state === 'failed') return <Note title={`${screen.title} stopped`} text={now.error ?? 'It ended by itself.'} action={{ label: 'Start Again', run: start }} />;
  if (now?.state !== 'running' || !now.url)
    return (
      <div className={s.note} role="status">
        <DotMatrix size={18} />
        <span className={s.noteText}>Starting {screen.title}…</span>
      </div>
    );
  // Its own server on this computer, so an origin of its own: it keeps its storage, and never sees the window's.
  return <PluginFrame plugin={plugin} url={now.url} title={screen.title} screen={screen.id} {...(projectId ? { projectId } : {})} />;
}

/** A screen per project, opened with none (⌘K, a place's tile): your projects, to pick from. */
function PickProject({ plugin, screen }: { plugin: PluginView; screen: ManifestScreen }) {
  const { home } = useBeluga();
  const actions = useActions();
  const projects = home.store.getState().projects.filter((p) => p.root && !p.error);
  // Where you were last: its place's tile and ⌘K open that project's again.
  const last = projects.length === 1 ? projects[0]!.id : lastProject(plugin.id, screen.id);
  const to = projects.some((p) => p.id === last) ? last : undefined;
  useEffect(() => {
    if (to) settleInto(() => actions.run({ type: 'view', view: { kind: 'plugin', plugin: plugin.id, screen: screen.id, projectId: to } }));
  }, [to]);
  if (to) return null;
  if (!projects.length) return <Note title={screen.title} text="Add a project to Beluga first. This page is about one." />;
  return (
    <div className={s.note}>
      <strong className={s.noteTitle}>{screen.title}</strong>
      <span className={s.noteText}>Pick a project</span>
      <div className={s.picks}>
        {projects.map((p) => (
          <Button key={p.id} onClick={() => actions.run({ type: 'view', view: { kind: 'plugin', plugin: plugin.id, screen: screen.id, projectId: p.id } })}>
            <span translate="no">{p.name}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}

interface NoteAction {
  readonly label: string;
  readonly run: () => void;
}

/** `says`: what the button sends to an agent, for who wants to read it first. */
function Note({ title, text, says, action, second }: { title: string; text: string; says?: string; action?: NoteAction; second?: NoteAction }) {
  return (
    <div className={s.note} role="status">
      <strong className={s.noteTitle}>{title}</strong>
      <span className={s.noteText}>{text}</span>
      {action ? (
        <span className={s.noteActions}>
          <Button variant="primary" onClick={action.run}>{action.label}</Button>
          {second ? <Button variant="quiet" onClick={second.run}>{second.label}</Button> : null}
        </span>
      ) : null}
      {says ? (
        <details className={s.says}>
          <summary>What it asks your agent</summary>
          <p>{says}</p>
        </details>
      ) : null}
    </div>
  );
}
