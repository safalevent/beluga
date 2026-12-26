/**
 * The sentinels' characters (docs/sentinel-bots.md): what they look like, as data, for every screen.
 * Browser-safe, and nothing here imports from the engine: the phone reads it too.
 */
export { CREATURE_TINTS, type Coat, type CreatureTint, coatOf } from './creature/palette.js';
export { SPECIES, SPECIES_LABEL, SPECIES_TINT, type Species } from './creature/rigs.js';
export { WEARS, WEARS_LABEL, type Wears, wearsFor } from './creature/wears.js';
export { type Layer, type Look, MOODS, type Mood, type Picture, type Stroke, draw, lookOf } from './creature/draw.js';
