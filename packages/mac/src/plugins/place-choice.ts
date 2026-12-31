import { PLACE_AT, type PlaceAt } from '../../../../src/plugins/manifest.js';

/**
 * Where you put your plugins' places (Settings › Plugins, or a right-click on one): kept with this
 * window's other looks (lib/prefs.ts), and always over what a plugin says for itself.
 */

/** `hidden`: in no list; ⌘K still opens it. */
export type PlaceSpot = PlaceAt | 'hidden';

/** How a line of places with more than fit behaves. `auto`: side by side while they fit, then it scrolls (or what a plugin asks for). */
export type LineStyle = 'fit' | 'scroll' | 'hover';
export type LineChoice = 'auto' | LineStyle;

export interface PlaceChoice {
  /** By plugin. Unset: where the plugin says. */
  readonly placeAt: Readonly<Record<string, PlaceSpot>>;
  readonly placesStyle: LineChoice;
  /** The sidebar modes in your order; one that isn't here comes after, where it was. */
  readonly placesOrder: readonly string[];
}

export const NO_CHOICE: PlaceChoice = { placeAt: {}, placesStyle: 'auto', placesOrder: [] };

const SPOTS: readonly unknown[] = [...PLACE_AT, 'hidden'];
const STYLES: readonly unknown[] = ['auto', 'fit', 'scroll', 'hover'];

/** The saved choice, with only what still means something. */
export function placeChoiceOf(saved: { readonly placeAt?: unknown; readonly placesStyle?: unknown; readonly placesOrder?: unknown }): PlaceChoice {
  const at = saved.placeAt && typeof saved.placeAt === 'object' ? Object.entries(saved.placeAt) : [];
  return {
    placeAt: Object.fromEntries(at.filter((x): x is [string, PlaceSpot] => SPOTS.includes(x[1]))),
    placesStyle: STYLES.includes(saved.placesStyle) ? (saved.placesStyle as LineChoice) : 'auto',
    placesOrder: Array.isArray(saved.placesOrder) ? saved.placesOrder.filter((x): x is string => typeof x === 'string') : [],
  };
}
