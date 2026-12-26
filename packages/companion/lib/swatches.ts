import { CREATURE_TINTS, type CreatureTint, coatOf } from '../../../src/shared/creature';

/** Colours for the parts of a whole, `first` its keeper's own: warm beside cool, so neighbours stay apart (as the computer's Kinds.tsx). */
export function swatches(first: string | undefined, dark: boolean): string[] {
  const order: readonly CreatureTint[] = CREATURE_TINTS.filter((_, i) => i % 2 === 0).concat(CREATURE_TINTS.filter((_, i) => i % 2 === 1));
  const own = CREATURE_TINTS.find((t) => t === first);
  return (own ? [own, ...order.filter((t) => t !== own)] : order).map((t) => coatOf(t, dark).body);
}
