import { OWN_PLACES, type ManifestPlace, type OwnPlace } from '../../../../src/plugins/manifest.js';
import { type PluginView, type PluginsState, pluginsOn } from '../../../../src/plugins/model.js';
import type { SidebarMode } from '../layout/sidebar-mode.js';
import { type LineStyle, NO_CHOICE, type PlaceChoice, type PlaceSpot } from './place-choice.js';

/** The places with your plugins' in them: which there are, where each is, in what order, and how a line of them behaves. */

export type BarPlace =
  | { readonly mode: OwnPlace; readonly own: OwnPlace; /** A plugin's name for it. */ readonly label?: string }
  | { readonly mode: SidebarMode; readonly plugin: PluginView; readonly place: ManifestPlace };

export interface PlaceLine {
  readonly style: LineStyle;
  readonly places: readonly BarPlace[];
}

export interface Places {
  /** Beluga's own and the plugins' beside them, in the sidebar's bottom card. */
  readonly bar: PlaceLine;
  /** A second line in that card, for plugins alone. */
  readonly row: PlaceLine;
  /** Rows at the top of the sidebar. */
  readonly side: readonly BarPlace[];
}

/** This many sit side by side in the narrowest sidebar; with more, the line scrolls. */
const FITS = 5;

export const pluginMode = (plugin: string, place: string): SidebarMode => `plugin:${plugin}/${place}`;

/** Where a plugin's place is: where you put it, else where it says. One in the spot of Beluga's own is in the bar. */
export const spotOf = (plugin: string, place: ManifestPlace, choice: PlaceChoice): PlaceSpot => choice.placeAt[plugin] ?? (place.replaces ? 'bar' : place.at);

/** A plugin's place a mode stands for, while the plugin is on. */
export function placeOfMode(state: PluginsState, mode: SidebarMode): { readonly plugin: PluginView; readonly place: ManifestPlace } | undefined {
  if (!mode.startsWith('plugin:')) return undefined;
  for (const plugin of pluginsOn(state)) {
    const place = plugin.manifest?.sidebar?.places.find((p) => pluginMode(plugin.id, p.id) === mode);
    if (place) return { plugin, place };
  }
  return undefined;
}

/**
 * Whether picking a place gives the sidebar to the plugin. One in a bar does, as Beluga's own do. A
 * row in the sidebar (or one that is hidden) is only a way to its page, so the sidebar stays as it
 * is, unless it has a list to show there.
 */
export function takesSidebar(plugin: PluginView, place: ManifestPlace, choice: PlaceChoice): boolean {
  const spot = spotOf(plugin.id, place, choice);
  if (spot === 'bar' || spot === 'row') return true;
  return Boolean(place.list) || plugin.manifest?.screens.find((x) => x.id === place.screen)?.per === 'project';
}

/** The place whose screen this is: the sidebar follows the page you open. */
export function modeOfScreen(state: PluginsState, plugin: string, screen: string, choice: PlaceChoice = NO_CHOICE): SidebarMode | undefined {
  const view = pluginsOn(state).find((p) => p.id === plugin);
  const place = view?.manifest?.sidebar?.places.find((p) => p.screen === screen);
  return view && place && takesSidebar(view, place, choice) ? pluginMode(plugin, place.id) : undefined;
}

/** All places as your plugins say, and as you put them. A later plugin has the last word over an earlier one, and you over both. */
export function placesOf(state: PluginsState, choice: PlaceChoice = NO_CHOICE): Places {
  const on = pluginsOn(state);
  const sidebars = on.flatMap((p) => (p.manifest?.sidebar ? [p.manifest.sidebar] : []));
  const hidden = new Set(sidebars.flatMap((s) => s.hide));
  const names = Object.assign({}, ...sidebars.map((s) => s.rename)) as Partial<Record<OwnPlace, string>>;
  const added = on.flatMap((plugin) => (plugin.manifest?.sidebar?.places ?? []).map((place) => ({ mode: pluginMode(plugin.id, place.id), plugin, place, spot: spotOf(plugin.id, place, choice) })));
  const inBar: BarPlace[] = [
    ...OWN_PLACES.flatMap((own): BarPlace[] => {
      // Moved elsewhere, a place no longer stands in for Beluga's own.
      const instead = added.filter((x) => x.place.replaces === own && x.spot === 'bar');
      if (instead.length) return instead;
      return hidden.has(own) ? [] : [{ mode: own, own, ...(names[own] ? { label: names[own] } : {}) }];
    }),
    ...added.filter((x) => x.spot === 'bar' && !x.place.replaces),
  ];
  const latest = [...sidebars].reverse();
  const theirs = latest.find((s) => s.order.length)?.order ?? [];
  // Your order by mode, else the plugins' by name.
  const rank = (x: BarPlace): number => {
    const mine = choice.placesOrder.indexOf(x.mode);
    if (choice.placesOrder.length) return mine < 0 ? choice.placesOrder.length : mine;
    const at = theirs.indexOf('own' in x ? x.own : x.place.id);
    return at < 0 ? theirs.length : at;
  };
  const sorted = (places: readonly BarPlace[]): BarPlace[] => places.map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i).map(({ x }) => x);
  const asked = latest.find((s) => s.bar)?.bar;
  const line = (places: readonly BarPlace[]): PlaceLine => {
    const auto = asked ?? (places.length > FITS ? 'scroll' : 'fit');
    return { style: choice.placesStyle === 'auto' ? auto : choice.placesStyle, places: sorted(places) };
  };
  const at = (spot: PlaceSpot): BarPlace[] => added.filter((x) => x.spot === spot);
  return { bar: line(inBar), row: line(at('row')), side: sorted(at('sidebar')) };
}

/** Your order after one place moved a step in its line. Undefined: there is no room that way. */
export function movedOrder(places: Places, mode: string, by: -1 | 1): readonly string[] | undefined {
  const lines = [places.bar.places, places.row.places, places.side].map((l) => l.map((x) => x.mode as string));
  const next = lines.map((l) => {
    const i = l.indexOf(mode);
    const other = l[i + by];
    return i < 0 || other === undefined ? undefined : l.map((x, k) => (k === i ? other : k === i + by ? mode : x));
  });
  return next.some(Boolean) ? next.flatMap((l, i) => l ?? lines[i]!) : undefined;
}
