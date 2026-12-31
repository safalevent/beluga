import { expect, it } from 'vitest';
import { NO_CHOICE, type PlaceChoice, placeChoiceOf } from '../packages/mac/src/plugins/place-choice.js';
import { modeOfScreen, movedOrder, placesOf } from '../packages/mac/src/plugins/places.js';
import { ManifestSchema } from '../src/plugins/manifest.js';
import type { PluginView, PluginsState } from '../src/plugins/model.js';

/** Where plugins' places are: as they say, and as you put them. */

const plugin = (id: string, sidebar: object): PluginView => ({
  id, name: id, dir: '/', source: 'folder', status: 'on', abilities: [], asks: [], rev: 1, programs: [], problems: [],
  manifest: ManifestSchema.parse({ id, name: id, screens: [{ id: 'main', title: 'Main', page: 'a.html' }], sidebar }),
});
const state: PluginsState = {
  paused: false,
  items: [
    plugin('board', { places: [{ id: 'p', label: 'Board', screen: 'main', replaces: 'files' }] }),
    plugin('clock', { places: [{ id: 'p', label: 'Clock', screen: 'main', at: 'row' }] }),
    plugin('mail', { places: [{ id: 'p', label: 'Mail', screen: 'main', at: 'sidebar' }] }),
  ],
};
const shape = (choice: PlaceChoice) => {
  const { bar, row, side } = placesOf(state, choice);
  return { bar: bar.places.map((x) => x.mode), row: row.places.map((x) => x.mode), side: side.map((x) => x.mode), style: bar.style };
};

it('follows the plugins, and you over them', () => {
  expect(shape(NO_CHOICE)).toEqual({ bar: ['chats', 'work', 'sentinel', 'plugin:board/p'], row: ['plugin:clock/p'], side: ['plugin:mail/p'], style: 'fit' });
  // Moved away, a place that stood in for Files gives Files back.
  const mine: PlaceChoice = { placeAt: { board: 'sidebar', clock: 'bar', mail: 'hidden' }, placesStyle: 'hover', placesOrder: [] };
  expect(shape(mine)).toEqual({ bar: ['chats', 'work', 'sentinel', 'files', 'plugin:clock/p'], row: [], side: ['plugin:board/p'], style: 'hover' });
  // A row in the sidebar only opens its page: the sidebar goes on listing what it did.
  expect([modeOfScreen(state, 'clock', 'main', mine), modeOfScreen(state, 'board', 'main', mine)]).toEqual(['plugin:clock/p', undefined]);
});

it('moves a place one step in its own line', () => {
  const places = placesOf(state);
  const placesOrder = movedOrder(places, 'plugin:board/p', -1)!;
  expect(shape({ ...NO_CHOICE, placesOrder }).bar).toEqual(['chats', 'work', 'plugin:board/p', 'sentinel']);
  expect(movedOrder(places, 'chats', -1)).toBeUndefined();
  expect(movedOrder(places, 'plugin:clock/p', 1)).toBeUndefined();
});

it('reads a saved choice that has nonsense in it', () => {
  expect(placeChoiceOf({ placeAt: { a: 'row', b: 'moon' }, placesStyle: 1, placesOrder: ['x', 2] })).toEqual({ placeAt: { a: 'row' }, placesStyle: 'auto', placesOrder: ['x'] });
});
