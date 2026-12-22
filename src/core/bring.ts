import { AsyncLocalStorage } from 'node:async_hooks';
import { keepPlaces } from './mentioned-places.js';

/**
 * Projects a message needs here before its agent starts on it (an @mentioned project the sender's
 * computer has: shared/bring.ts). Carried beside the message, as core/by-hand.ts does, so every way
 * a message reaches its agent (a chat, a new chat, a new worktree) waits for them at one place.
 */

/** Gets them ready here. `say`: what it's doing now; `signal`: Stop took the message back. → what the agent is told; throws why it can't. */
export type GetProjects = (say: (doing: string) => void, channel: string, signal?: AbortSignal) => Promise<string>;

export interface Bringing {
  readonly names: readonly string[];
  readonly get: GetProjects;
}

interface Carried extends Bringing {
  readonly text: string;
}

const carried = new AsyncLocalStorage<Carried>();
const spent = new WeakSet<Carried>();
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Run a send whose words need these projects first. */
export const withProjects = <T>(text: string, bring: Bringing, work: () => T): T => carried.run({ ...bring, text: plain(text) }, work);

/** The projects the message now being sent needs first, only for those words. */
export function needsProjects(prompt: string): Bringing | undefined {
  const c = carried.getStore();
  const asked = plain(prompt);
  if (!c || spent.has(c) || !asked || !(c.text.includes(asked) || asked.includes(c.text))) return undefined;
  return c;
}

/** The same, once only: from then on they're being seen to. */
export function takeProjects(prompt: string): Bringing | undefined {
  const c = needsProjects(prompt) as Carried | undefined;
  if (c) spent.add(c);
  return c;
}

/** `later`, called from anywhere, still carries what this message needs and the places it mentions (it waits for its worktree first). */
export function keepProjects<A extends readonly unknown[]>(later: (...args: A) => void): (...args: A) => void {
  const c = carried.getStore();
  return keepPlaces(c ? (...args) => carried.run(c, () => later(...args)) : later);
}
