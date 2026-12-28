import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { readNewest } from '../core/place-file.js';
import { writeJson } from '../net/mesh/files.js';
import type { FactoryView } from '../shared/factory.js';

/**
 * The name on your commits on a factory (BLG-1746), asked once on your own computer: you have work
 * there and the factory has no name for you, so git would refuse its commits. It offers the name git
 * uses here. A no is kept; you can set it any time in the factory's Accounts.
 */

export interface GitName {
  readonly name: string;
  readonly email: string;
}

export interface GitNameAskDeps {
  /** Where the factories asked about are kept. */
  readonly file: string;
  /** git's own name and email on this computer; undefined: it has none. */
  readonly here: () => Promise<GitName | undefined>;
  /** Your answer; undefined: none in time (asked again when Beluga starts next). */
  readonly ask: (factory: string, who: GitName) => Promise<boolean | undefined>;
  readonly set: (factoryId: string, who: GitName) => Promise<unknown>;
  readonly log?: (line: string) => void;
}

const Kept = z.object({ v: z.literal(1), asked: z.array(z.string()).max(500) });

/** → look(factories): call it each time they change. */
export function gitNameAsk(deps: GitNameAskDeps): (factories: readonly FactoryView[]) => void {
  const now = new Set<string>();
  const asked = (): string[] => {
    try {
      const kept = Kept.safeParse(JSON.parse(readNewest(deps.file)));
      return kept.success ? kept.data.asked : [];
    } catch {
      return [];
    }
  };
  const one = async (f: FactoryView): Promise<void> => {
    const who = await deps.here();
    if (!who) return;
    const yes = await deps.ask(f.name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 80), who);
    if (yes) await deps.set(f.id, who);
    if (yes !== undefined) writeJson(deps.file, { v: 1, asked: [...new Set([...asked(), f.id])].slice(-500) });
  };
  return (factories) => {
    for (const f of factories) {
      const { git, peerId } = f.you;
      if (!f.online || !git || git.name || now.has(f.id) || !f.items.some((it) => it.owned.owner === peerId)) continue;
      now.add(f.id);
      if (!asked().includes(f.id)) void one(f).catch((err: unknown) => deps.log?.(`factory: couldn't set your commit name on ${f.name}: ${String(err)}`));
    }
  };
}
