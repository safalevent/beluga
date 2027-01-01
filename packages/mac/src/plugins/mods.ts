import * as React from 'react';
import type { ComponentType } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { PluginView } from '@beluga/plugins/model.js';
import type { PluginEventKind } from '@beluga/plugins/team/model.js';
import { type Actions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { inApp, windowsApp } from '../lib/boot.js';
import { callsFor, snapshotOf } from './calls.js';
import { markStarting } from './safe.js';
import { SLOTS, type PartName, type SlotName, addPiece } from './slots.js';
import { onStored } from './stored.js';
import { UI } from './ui.js';
import { onCommand } from './commands.js';
import { onMayReload, saidOf } from './may-reload.js';

/**
 * Mods: a plugin's own module inside the window (manifest `mod`, docs/plugins.md). It gets one
 * object, and all it does through it is undone when the plugin is reloaded or turned off.
 */

/** Where the module loads from: in the app, its own scheme (src-tauri/src/plugin_files.rs), which the window's policy lets run; in a development browser, the plugins' server. */
export function modUrl(p: PluginView): string {
  const rest = `${p.key}/${p.rev}/${p.manifest!.mod}`;
  if (!inApp()) return `${p.base}${p.manifest!.mod}`;
  return windowsApp() ? `http://beluga-plugin.localhost/${rest}` : `beluga-plugin://localhost/${rest}`;
}

/** What the mod is among its plugin's pages (stored.ts). */
const MOD = 'mod';

const TEAM_EVENTS: ReadonlySet<string> = new Set<PluginEventKind>(['shared', 'people', 'say', 'claims']);

const isPart = (at: string): at is PartName => /^(page|place):[a-z_]+$/.test(at);

/** Start one → stops it. It never throws: what goes wrong is one of the plugin's problems. */
export function startMod(o: { readonly plugin: PluginView; readonly client: SocketClient; readonly actions: Actions }): () => void {
  const { plugin, client, actions } = o;
  const undo: Array<() => unknown> = [];
  let stopped = false;
  const fail = (err: unknown): void => void client.api.plugins.note(plugin.id, plugin.manifest!.mod!, err instanceof Error ? (err.stack ?? err.message).slice(0, 4000) : String(err)).catch(() => undefined);
  const keep = (off: () => unknown): (() => void) => {
    let done = false;
    const once = (): void => {
      if (done) return;
      done = true;
      try {
        off();
      } catch (err) {
        fail(err);
      }
    };
    undo.push(once);
    // Added after the plugin went (an await in the mod): undone at once.
    if (stopped) once();
    return once;
  };
  const calls = callsFor({ client, actions, plugin: plugin.id, me: MOD, trusted: true });
  // An update of it loads the whole window again: not while you are in it.
  if (plugin.manifest!.modReloadsWindow) keep(onMayReload(plugin.id, async () => (document.hasFocus() ? 'you are using Beluga.' : '')));
  const call =
    (name: string) =>
    async (...args: readonly unknown[]): Promise<unknown> =>
      calls[name]!(...args);

  const beluga = Object.freeze({
    plugin: { id: plugin.id, name: plugin.name, version: plugin.manifest!.version, dir: plugin.dir },
    React,
    h: React.createElement,
    ui: UI,
    useApp,
    client,
    run: actions.run,
    slot: (at: SlotName, component: ComponentType) => {
      if (!(SLOTS as readonly string[]).includes(at)) throw new Error(`There is no slot called ${at}: ${SLOTS.join(', ')}`);
      return keep(addPiece(plugin.id, at, component as ComponentType<never>));
    },
    replace: (at: string, component: ComponentType<never>) => {
      if (!isPart(at)) throw new Error('replace takes page:<view kind> or place:<chats | work | sentinel | files>');
      return keep(addPiece(plugin.id, at, component));
    },
    style: (css: string) => {
      const el = document.createElement('style');
      el.dataset.pluginStyle = plugin.id;
      el.textContent = css;
      document.head.append(el);
      return keep(() => el.remove());
    },
    cleanup: (fn: () => unknown) => void keep(fn),
    beforeReload: (fn: () => unknown) => keep(onMayReload(plugin.id, async () => saidOf(await fn()))),
    on: (event: 'state' | 'command' | 'storage' | PluginEventKind, fn: (data: unknown) => void) => {
      if (event === 'storage') return keep(onStored(plugin.id, MOD, (key) => fn({ key })));
      if (event === 'command') return keep(onCommand(plugin.id, (command, screen) => (screen ? undefined : fn(command))));
      if (event === 'state') return keep(client.store.subscribe(() => fn(snapshotOf(client.store.getState()))));
      if (TEAM_EVENTS.has(event)) return keep(client.onIntent((i) => (i.type === 'plugin_event' && i.event.plugin === plugin.id && i.event.kind === event && i.event.via !== MOD ? fn({ ...(typeof i.event.data === 'object' ? i.event.data : {}), project: i.event.project }) : undefined)));
      throw new Error("on takes 'state', 'command', 'storage', 'shared', 'people', 'say' or 'claims'");
    },
    state: call('state'),
    open: call('open'),
    openExternal: call('openExternal'),
    toast: call('toast'),
    badge: call('badge'),
    storage: { all: call('storage.all'), get: call('storage.get'), set: call('storage.set'), remove: (key: string) => calls['storage.set']!(key, null) },
    chats: { start: call('chats.start'), send: call('chats.send') },
    program: { start: call('program.start'), stop: call('program.stop') },
    /** One call of a project's shared data (docs/plugins.md): team(project, 'shared.get', key). */
    team: (project: string, name: string, ...args: readonly unknown[]) => call('team')(name, args, project),
    notify: (note: unknown) => call('team')('notify', [note]),
    call: (method: string, ...args: readonly unknown[]) => call('call')(method, args),
  });

  void (async () => {
    markStarting(plugin.id);
    const module = (await import(/* @vite-ignore */ modUrl(plugin))) as { default?: unknown; activate?: unknown };
    if (stopped) return;
    const activate = module.default ?? module.activate;
    if (typeof activate !== 'function') throw new Error(`${plugin.manifest!.mod} has no default function: export default function activate(beluga) { … }`);
    const off = (await (activate as (b: typeof beluga) => unknown)(beluga)) as unknown;
    if (typeof off === 'function') keep(off as () => unknown);
  })().catch(fail);

  return () => {
    stopped = true;
    for (const off of undo.splice(0).reverse()) off();
  };
}
