import type { Manifest } from './manifest.js';
import type { PluginsTeamState } from './team/model.js';

/**
 * Plugins as screens see them (docs/plugins.md). Browser-safe. `base` is where a plugin's files are
 * served on this computer, under a name nobody can guess; nothing here is a token.
 */

export type PluginStatus =
  /** Turned off, or never turned on. */
  | 'off'
  | 'on'
  /** It wants to do more than you agreed to: it waits for your yes. */
  | 'asks'
  /** Its folder or manifest can't be read. */
  | 'broken';

export interface PluginProblem {
  readonly at: number;
  /** Where it came from: the manifest, a page, a program, the mod. */
  readonly from: string;
  readonly text: string;
}

export interface PluginProgramView {
  readonly program: string;
  /** The project's folder id it runs for; unset: the computer's one. */
  readonly project?: string;
  readonly state: 'starting' | 'running' | 'failed';
  readonly url?: string;
  readonly error?: string;
}

/** New versions of a plugin whose folder is a Git clone (updates.ts). */
export interface PluginUpdates {
  /** Your switch. Off until you turn it on. */
  readonly on: boolean;
  /**
   * Why the newest version isn't here. `asks`: it wants to do more. `waits`: it would interrupt something.
   * `left`: Beluga doesn't touch its folder, or can't ask online. `failed`: it didn't start, and the one before is back.
   */
  readonly state?: 'asks' | 'waits' | 'left' | 'failed';
  /** The same in words. */
  readonly text?: string;
  /** With `asks`: what the new version is. */
  readonly next?: Manifest;
}

export interface PluginView {
  readonly id: string;
  readonly name: string;
  readonly dir: string;
  /** Read in place from your folder, unpacked from a zip into Beluga's own, or the example that comes with Beluga. */
  readonly source: 'folder' | 'zip' | 'example';
  /** The chat that changes it (packages/mac/src/plugins/PluginBuilder.tsx), once there is one. */
  readonly chat?: string;
  /** You turned its notifications off. */
  readonly muted?: true;
  readonly status: PluginStatus;
  /** Unset while broken before it was ever read. */
  readonly manifest?: Manifest;
  /** What it can do, and which of it you haven't agreed to yet. */
  readonly abilities: readonly string[];
  readonly asks: readonly string[];
  /** Its icon as a picture, when it has one. */
  readonly icon?: string;
  /** Place icons that are its own files, by path. */
  readonly icons?: Readonly<Record<string, string>>;
  /** Grows with each reload: what draws the plugin draws it again. */
  readonly rev: number;
  /** Where its files are while it is on, ending with "/". */
  readonly base?: string;
  /** The address of its mod's files in the app (a scheme of the app's own); set with a mod that is on. */
  readonly key?: string;
  readonly programs: readonly PluginProgramView[];
  readonly problems: readonly PluginProblem[];
  /** Unset: its folder is no Git clone, so Beluga finds no new versions of it. */
  readonly updates?: PluginUpdates;
}

/** What a plugin keeps in Beluga (`beluga.storage`, and its programs' own files). */
export interface PluginKept {
  readonly bytes: number;
  readonly keys: readonly string[];
}

export interface PluginsState {
  /** Every plugin is off for now, whatever each one's own switch says. */
  readonly paused: boolean;
  readonly items: readonly PluginView[];
  /** What they share with your projects' teams, and what teammates use (plugins/team). */
  readonly team?: PluginsTeamState;
}

export const NO_PLUGINS: PluginsState = { paused: false, items: [] };

export interface PluginsSlice {
  readonly plugins: PluginsState;
}

export type PluginsAction = { readonly type: 'plugins'; readonly plugins: PluginsState };

/** The plugins that show in the window now, in the order you added them. */
export const pluginsOn = (state: PluginsState): PluginView[] => (state.paused ? [] : state.items.filter((p) => p.status === 'on'));
