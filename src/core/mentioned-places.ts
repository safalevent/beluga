import { AsyncLocalStorage } from 'node:async_hooks';
import type { PlaceMention } from '../shared/place-mentions.js';

/**
 * The places a message mentions, as the sender's computer knows them, carried beside the message
 * (as core/bring.ts does): a factory's own list isn't the sender's.
 */
interface Carried {
  readonly text: string;
  readonly places: readonly PlaceMention[];
}

const carried = new AsyncLocalStorage<Carried>();
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

export const withPlaces = <T>(text: string, places: readonly PlaceMention[] | undefined, work: () => T): T => (places?.length ? carried.run({ text: plain(text), places }, work) : work());

/** What came with the message now being sent, only for its own words. */
export function carriedPlaces(prompt: string): readonly PlaceMention[] | undefined {
  const c = carried.getStore();
  const asked = plain(prompt);
  return c && asked && (c.text.includes(asked) || asked.includes(c.text)) ? c.places : undefined;
}

/** `later`, called from anywhere, still carries them (the message waits for its worktree first). */
export function keepPlaces<A extends readonly unknown[]>(later: (...args: A) => void): (...args: A) => void {
  const c = carried.getStore();
  return c ? (...args) => carried.run(c, () => later(...args)) : later;
}
