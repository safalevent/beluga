import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import { externalRequester } from '../core/trust.js';
import { chatBusy } from '../external/adapters/session-reads.js';
import { pluginAgentId, pluginLineOf } from '../external/plugin-line.js';
import { NO_PLUGINS, type PluginsState } from './model.js';
import { Plugins, pluginInZip } from './plugins.js';
import { attachPlugins, detachPlugins } from './registry.js';
import { teamCall } from './team/calls.js';
import type { PluginsTeamState } from './team/model.js';
import { PluginTeams } from './team/plugin-teams.js';
import { ProgramApi } from './team/program-api.js';
import { attachPluginTeams, detachPluginTeams } from './team/registry.js';

/**
 * A `beluga` command for plugins' programs (one can ask Beluga for its tasks with it): this Beluga's
 * own, by its whole path, as an app's isn't on anyone's PATH. → its folder.
 */
function belugaCommand(home: string): string | undefined {
  const cli = process.argv[1];
  if (!cli) return undefined;
  const bin = path.join(home, 'bin');
  const run = [process.execPath, ...process.execArgv, cli];
  try {
    mkdirSync(bin, { recursive: true });
    if (process.platform === 'win32') writeFileSync(path.join(bin, 'beluga.cmd'), `@set "BELUGA_HOME=${belugaHome()}"\r\n@${run.map((x) => `"${x}"`).join(' ')} %*\r\n`);
    else writeFileSync(path.join(bin, 'beluga'), `#!/bin/sh\nBELUGA_HOME=${quote(belugaHome())} exec ${run.map(quote).join(' ')} "$@"\n`, { mode: 0o755 });
    return bin;
  } catch (err) {
    console.warn(`plugins: no beluga command for programs: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}
const quote = (x: string): string => `'${x.replaceAll("'", "'\\''")}'`;

/** How long a zip for a teammate stays, to be fetched. */
const SENT_MS = 60 * 60_000;

/** Where plugins made in Beluga go: ~/Beluga/plugins, beside an agent's scratch projects, or BELUGA_PLUGINS_HOME. */
const mineHome = (): string => process.env.BELUGA_PLUGINS_HOME || path.join(os.homedir(), 'Beluga', 'plugins');

/** The one that comes with Beluga: in the repository, and beside `dist` in the app (scripts/build-sidecar.mjs). */
const EXAMPLE = path.resolve(import.meta.dirname, '../../examples/plugins/notes');

/** Start your plugins for the daemon: what ~/.beluga/plugins/plugins.json has. The demo's are in its own home. */
export function launchPlugins({ session, store, askPages }: { readonly session: Session; readonly store: Store; /** Ask the plugin's open pages whether an update may load them again (their "not now", in words). */ readonly askPages?: (plugin: string) => Promise<string | undefined> }): () => void {
  const home = path.join(belugaHome(), 'plugins');
  const bin = belugaCommand(home);
  let teams: PluginTeams | undefined;
  /** Zips on their way to a teammate: they are read as they go. */
  const sent = new Map<() => void, NodeJS.Timeout>();
  let state: PluginsState = NO_PLUGINS;
  let shared: PluginsTeamState | undefined;
  const show = (): void => store.dispatch({ type: 'plugins', plugins: { ...state, ...(shared ? { team: shared } : {}) } });
  const plugins = new Plugins({
    home,
    mine: mineHome(),
    example: EXAMPLE,
    ...(bin ? { bin } : {}),
    inUse: async (id) => {
      // Its own runs, and any turn in a chat it started: they may read the plugin's files.
      const agent = pluginAgentId(id);
      const state = store.getState();
      const works = session.host.externalRunChannels(externalRequester(agent)).length > 0 || state.projects.some((p) => p.workspaces.some((w) => w.startedByAgent?.id === agent && chatBusy(state, `ws:${w.id}`)));
      return works ? 'an agent works for it.' : askPages?.(id);
    },
    wantsMore: (id) => session.notifier.notify({ kind: 'people', title: `A new version of ${plugins.facts(id)?.name ?? id} wants to do more`, body: 'It waits for your yes in Settings › Plugins.' }),
    show: (next) => {
      state = next;
      show();
      teams?.pluginsChanged();
    },
    team: {
      open: (id, project) => programs.open(id, project),
      closeTokens: (id) => programs.closeTokens(id),
      drop: (id) => teams?.dropStores(id),
      forget: (id, withData) => teams?.forget(id, withData),
    },
    project: (id) => {
      const p = store.getState().projects.find((x) => x.id === id);
      return p?.root ? { name: p.name, root: p.root } : undefined;
    },
    // Asked for at each call: the line starts after the plugins do (external/launch.ts).
    line: {
      open: async (id, project) => pluginLineOf(session)?.open(id, project),
      closeTokens: (id) => pluginLineOf(session)?.closeTokens(id),
      drop: (id) => pluginLineOf(session)?.drop(id),
      call: async (id, tool, args) => {
        const line = pluginLineOf(session);
        if (!line) throw new Error('Beluga is still starting');
        return line.call(id, tool, args);
      },
    },
  });
  const roots = (): readonly string[] => store.getState().projects.flatMap((p) => (p.root ? [p.id] : []));
  teams = new PluginTeams({
    file: path.join(home, 'teams.json'),
    dirFor: (id) => plugins.sharedDir(id),
    plugin: (id) => plugins.facts(id),
    plugins: () => plugins.ids(),
    project: (id) => store.getState().projects.find((p) => p.id === id && p.root),
    projects: roots,
    self: () => ({ id: '', name: store.getState().network.self?.name ?? store.getState().self?.name ?? 'You', me: true }),
    emit: (event) => {
      programs.hear(event);
      session.intents.emit({ type: 'plugin_event', event }, undefined);
    },
    notify: (e) => session.notifier.notify(e),
    show: (next) => {
      shared = next;
      show();
    },
    give: async (id, peer) => {
      const { name, data } = plugins.pack(id);
      // Nothing under ~/.beluga is ever sent, so it goes from a folder of its own.
      const out = mkdtempSync(path.join(os.tmpdir(), 'beluga-plugin-'));
      const file = path.join(out, name);
      const clean = (): void => rmSync(out, { recursive: true, force: true });
      sent.set(clean, setTimeout(() => (sent.delete(clean), clean()), SENT_MS).unref());
      writeFileSync(file, data, { mode: 0o600 });
      await session.remote.sendFile(peer, file, `The plugin ${plugins.facts(id)?.name ?? id}, as you asked.`);
    },
  });
  const programs = new ProgramApi({
    may: (id) => {
      const p = plugins.facts(id);
      return Boolean(p?.on && (p.team || p.notify));
    },
    call: ({ plugin, project, via }, name, args) => teamCall(teams!, plugins.facts(plugin), { plugin, project, via }, name, args),
  });
  session.remote.fileWanted = (from, name) => teams?.wantedFile(from, name) ?? false;
  // A plugin you asked a teammate for: into your plugins, off, instead of a file in Downloads to find.
  session.remote.fileTaken = async (from, file) => {
    const id = file.toLowerCase().endsWith('.zip') ? pluginInZip(file) : undefined;
    if (!id || !teams?.wanted(id, from)) return false;
    const who = store.getState().network.friends.find((f) => f.peerId === from)?.name ?? 'A teammate';
    try {
      await plugins.add(file);
    } catch (err) {
      session.toast(`${who} sent the plugin, but it couldn’t be added: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return false;
    }
    teams.got(id);
    rmSync(file, { force: true });
    session.notifier.notify({ kind: 'people', title: `${plugins.facts(id)?.name ?? id} is here from ${who}`, body: 'It is off. Turn it on in Settings › Plugins.' });
    return true;
  };
  // A project came or went.
  const offProjects = store.onAction((a) => void (a.type === 'projects' ? teams?.publish() : undefined));
  attachPlugins(session, plugins);
  attachPluginTeams(session, teams);
  void plugins.start().catch((err: unknown) => console.warn(`plugins: ${err instanceof Error ? err.message : String(err)}`));
  return () => {
    offProjects();
    session.remote.fileTaken = undefined;
    session.remote.fileWanted = undefined;
    detachPluginTeams(session);
    detachPlugins(session);
    teams?.stop();
    programs.close();
    for (const [clean, timer] of sent) {
      clearTimeout(timer);
      clean();
    }
    plugins.stop();
  };
}
