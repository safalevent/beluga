/**
 * What a plugin's data for a team looks like to its pages, its programs and Beluga's screens
 * (docs/plugins.md, "Work with a team"). Browser-safe: types only, and small helpers.
 */

/** Someone, as a plugin sees them. */
export interface PluginPerson {
  readonly id: string;
  readonly name: string;
  readonly me?: true;
}

/** One thing in the shared data, with who set it last. */
export interface SharedEntry {
  readonly key: string;
  readonly value: unknown;
  readonly by: PluginPerson;
  readonly at: number;
  /** This write: give it back as `if` to change only what you read. */
  readonly version: string;
}

export interface TeamPerson extends PluginPerson {
  readonly online: boolean;
  /** The version of this plugin they use on this project. Unset: they don't use it there. */
  readonly version?: string;
  /** What the plugin said they are at now (`beluga.team.here`). */
  readonly here?: unknown;
}

/** Whether a plugin shares its data on one project: `none` when nobody else is on it. */
export type SharingState = 'none' | 'ask' | 'on' | 'off';

export interface TeamView {
  readonly me: PluginPerson;
  readonly sharing: SharingState;
  readonly people: readonly TeamPerson[];
}

export interface ClaimView {
  readonly key: string;
  readonly by: PluginPerson;
  /** Yours, on this computer. */
  readonly mine: boolean;
  readonly until: number;
  readonly note?: string;
  /** False: someone who uses the plugin is away and may hold it too. */
  readonly sure?: boolean;
}

/** Something happened in a plugin's team data. */
export type PluginEventKind = 'shared' | 'people' | 'say' | 'claims';
export interface PluginEvent {
  readonly plugin: string;
  readonly project: string;
  readonly kind: PluginEventKind;
  readonly data: unknown;
  /** Who made it happen here (a page, a program): it knows already. */
  readonly via?: string;
}

/** What screens show about a plugin and the team of a project. */
export interface PluginShareView {
  readonly plugin: string;
  readonly project: string;
  readonly state: Exclude<SharingState, 'none'>;
  /** Who is on the project's team, by name. */
  readonly people: readonly string[];
  /** Who of them uses it there. */
  readonly using: readonly string[];
}

/** A plugin your teammates use on a project, that you don't have, or have older. */
export interface PluginOffer {
  readonly plugin: string;
  readonly name: string;
  readonly version: string;
  readonly project: string;
  readonly by: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** The version you have (on or off). */
  readonly have?: string;
  /** Who you asked for it. */
  readonly asked?: string;
}

/** A teammate asks you for one of your plugins. */
export interface PluginAsk {
  readonly id: string;
  readonly plugin: string;
  readonly name: string;
  readonly from: string;
  readonly who: string;
}

export interface PluginsTeamState {
  readonly shares: readonly PluginShareView[];
  readonly offers: readonly PluginOffer[];
  readonly asks: readonly PluginAsk[];
}

/** Where a plugin's notification goes: the notice's channel. */
export interface PluginPlaceRef {
  readonly plugin: string;
  readonly screen?: string;
  readonly project?: string;
  readonly ref?: string;
}
const CHANNEL = 'plugin:';
export const pluginChannel = (to: PluginPlaceRef): string =>
  `${CHANNEL}${to.plugin}?${new URLSearchParams(Object.entries({ screen: to.screen, project: to.project, ref: to.ref }).filter((e): e is [string, string] => Boolean(e[1]))).toString()}`;
export function placeOfChannel(channel: string | undefined): PluginPlaceRef | undefined {
  if (!channel?.startsWith(CHANNEL)) return undefined;
  const [plugin, rest] = channel.slice(CHANNEL.length).split('?', 2);
  const q = new URLSearchParams(rest ?? '');
  const get = (k: string): string | undefined => q.get(k) ?? undefined;
  const [screen, project, ref] = [get('screen'), get('project'), get('ref')];
  return plugin ? { plugin, ...(screen ? { screen } : {}), ...(project ? { project } : {}), ...(ref ? { ref } : {}) } : undefined;
}
