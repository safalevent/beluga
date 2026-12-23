import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { FactoryView } from '../shared/factory.js';
import { Sorting, sortingOf } from '../shared/sorting.js';

/**
 * Members of one factory can sort their chats differently, or not at all: each member's app tells the
 * factory its owner's Sidebar categories settings, and the factory settles and archives by itself only
 * as the chat's owner chose (core/triage/service.ts).
 */

const SortingFile = z.object({ v: z.literal(1), members: z.record(z.string().max(200), Sorting).default({}) });

/** On the factory: each member's choice (~/.beluga/factory/sorting.json). */
export class SortingBook {
  private state: z.infer<typeof SortingFile>;

  constructor(private readonly file: string) {
    const parsed = SortingFile.safeParse(readJson(file));
    this.state = parsed.success ? parsed.data : { v: 1, members: {} };
  }

  of(peer: string): Sorting | undefined {
    return Object.hasOwn(this.state.members, peer) ? this.state.members[peer] : undefined;
  }

  set(peer: string, sorting: Sorting): void {
    if (JSON.stringify(this.of(peer)) === JSON.stringify(sorting)) return;
    this.state = { ...this.state, members: { ...this.state.members, [peer]: sorting } };
    writeJson(this.file, this.state);
  }
}

export interface SortingSenderDeps {
  readonly subscribe: (listener: () => void) => () => void;
  readonly state: () => { readonly prefs: Sorting; readonly factories: ReadonlyArray<Pick<FactoryView, 'id' | 'online'>> };
  /** Tell a factory you're in (not one this computer is). */
  readonly tell: (factory: string, sorting: Sorting) => Promise<unknown>;
}

/** In your app: each factory hears your choice when it links, and when you change it. Once per link, so an older factory that refuses it isn't asked again and again. */
export function sendSorting(deps: SortingSenderDeps): () => void {
  const told = new Map<string, string>();
  const look = (): void => {
    const { prefs, factories } = deps.state();
    const mine = sortingOf(prefs);
    const said = JSON.stringify(mine);
    for (const id of told.keys()) if (!factories.some((f) => f.id === id && f.online)) told.delete(id);
    for (const f of factories) {
      if (!f.online || told.get(f.id) === said) continue;
      told.set(f.id, said);
      void deps.tell(f.id, mine).catch(() => undefined);
    }
  };
  const off = deps.subscribe(look);
  look();
  return off;
}
