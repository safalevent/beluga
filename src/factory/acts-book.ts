import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';

/**
 * Whom the last run in each chat on a factory acted for (AgentHost.actsFor), kept over a restart: a run
 * that goes on acts for the same member, or for nobody. In ~/.beluga/factory/acts.json (0600).
 */
const ActsFile = z.object({
  v: z.literal(1),
  /** The book began then: an older chat that isn't in it may have had anyone's run last. */
  since: z.number().int().nonnegative(),
  /** Channel → the member's peer id; '' nobody. */
  last: z.record(z.string().max(200), z.string().max(200)),
});

export interface ActsKept {
  /** The member; '' nobody; undefined: no run there yet. */
  readonly get: (channel: string, createdAt: number | undefined) => string | undefined;
  readonly set: (channel: string, member: string | undefined) => void;
}

const books = new WeakMap<object, ActsKept>();

export const attachActsBook = (session: object, book: ActsKept): void => void books.set(session, book);

/** The book of this Beluga, once it is a factory: nothing is kept before that. */
export const actsKeptOf = (session: object): ActsKept => ({
  get: (channel, createdAt) => books.get(session)?.get(channel, createdAt),
  set: (channel, member) => books.get(session)?.set(channel, member),
});

export function actsBook(home: string, now: () => number = Date.now): ActsKept {
  const file = path.join(home, 'factory', 'acts.json');
  const read = ActsFile.safeParse(readJson(file));
  let book = read.success ? read.data : { v: 1 as const, since: now(), last: {} };
  if (!read.success) writeJson(file, book);
  return {
    get: (channel, createdAt) => book.last[channel] ?? ((createdAt ?? 0) < book.since ? '' : undefined),
    set: (channel, member) => {
      if (book.last[channel] === (member ?? '')) return;
      book = { ...book, last: { ...book.last, [channel]: member ?? '' } };
      writeJson(file, book);
    },
  };
}
