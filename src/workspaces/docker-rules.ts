import { type DockerRule, type Fate, fateByRule } from '../shared/docker-choice.js';
import { type Inspected, type OpenContainer, asOpen, composeName, placedIn, spellings } from './docker.js';

/**
 * Whose a container is, and so what happens to it when a chat goes (BLG-1839). Pure: it is given what
 * Docker says, what was seen (docker-watch.ts) and which chats are there.
 *
 * - own: this chat made it and nobody else uses it. The project's rule says what happens to it.
 * - shared: another chat uses it, it was there before this chat, or its Compose project has a name
 *   every worktree shares. It stays, unless someone picks otherwise in the dialog.
 * - unknown: it may be this chat's, but Beluga can't be sure. It stays too.
 */
export type Standing = 'own' | 'shared' | 'unknown';

/** How a link between a chat and something in Docker is known. */
export type How = 'folder' | 'mount' | 'command' | 'maybe';

/** One chat's tie to a container, volume, network or image. */
export interface DockerLink {
  readonly chat: string;
  readonly role: 'made' | 'uses';
  /** folder, mount: Docker's own labels and mounts say so. command: its agent's command did it. maybe: two chats' commands could have. */
  readonly how: How;
  readonly at: number;
}

/** A chat or worktree that is there now (not archived). */
export interface DockerPlace {
  readonly id: string;
  readonly name: string;
  /** Its own folder; unset for a chat in a folder it shares (a main folder). */
  readonly dir?: string;
  readonly createdAt: number;
}

export interface LeavingContainer extends OpenContainer {
  readonly standing: Standing;
  /** Why it isn't only this chat's, in a few words. */
  readonly why?: string;
  /** What the project's rule calls it. */
  readonly key: string;
  /** What happens to it when nobody picks. */
  readonly fate: { readonly archive: Fate; readonly delete: Fate };
}

export interface JudgeInput {
  readonly place: DockerPlace;
  readonly containers: readonly Inspected[];
  /** Seen links, by full container id. */
  readonly links: (id: string) => readonly DockerLink[];
  /** The other chats and worktrees there now. */
  readonly others: readonly DockerPlace[];
  /** Who has a connection open to a published port now: a chat's name, or a folder's. */
  readonly connected: ReadonlyMap<number, readonly string[]>;
  readonly rule?: DockerRule;
}

const names = (list: readonly string[]): string => {
  const all = [...new Set(list)];
  return all.length > 2 ? `${all.slice(0, 2).join(', ')} and ${all.length - 2} more` : all.join(' and ');
};

/** The containers a chat made or uses, each with whose it is and what happens to it. */
export function judge(input: JudgeInput): LeavingContainer[] {
  const { place, others, rule } = input;
  const dirs = place.dir ? spellings(place.dir) : [];
  const elsewhere = others.flatMap((o) => (o.dir ? [{ name: o.name, dirs: spellings(o.dir) }] : []));
  const byId = new Map(others.map((o) => [o.id, o.name]));
  return input.containers.flatMap((c): LeavingContainer[] => {
    const links = input.links(c.Id ?? '');
    const here = placedIn(c, dirs);
    const mine = links.filter((l) => l.chat === place.id);
    if (!here && !mine.length) return [];
    const open = asOpen(c);
    const key = open.service ?? open.name;
    const users = [
      ...links.flatMap((l) => (l.chat !== place.id && byId.has(l.chat) ? [byId.get(l.chat)!] : [])),
      ...elsewhere.filter((o) => placedIn(c, o.dirs)).map((o) => o.name),
      ...open.ports.flatMap((p) => input.connected.get(p) ?? []),
    ];
    const made = Boolean(here) || mine.some((l) => l.role === 'made' && l.how !== 'maybe');
    const created = Date.parse(c.Created ?? '');
    const said = (standing: Standing, why?: string): LeavingContainer[] => {
      const fate = (leaving: 'archive' | 'delete'): Fate => (standing === 'own' ? fateByRule(rule, key, leaving) : 'keep');
      return [{ ...open, key, standing, ...(why ? { why } : {}), fate: { archive: fate('archive'), delete: fate('delete') } }];
    };
    if (users.length) return said('shared', `${names(users)} ${new Set(users).size > 1 ? 'use' : 'uses'} it too`);
    // A name of its own (its folder's) is a stack per worktree; any other is one stack for all of them.
    if (open.project && (!place.dir || open.project !== composeName(place.dir))) return said('shared', `every worktree shares the ${open.project} stack`);
    if (!made && mine.some((l) => l.how === 'maybe')) return said('unknown', 'another chat may have started it');
    if (!made) return said('shared', created && created < place.createdAt ? 'it was there before this chat' : 'this chat didn’t start it');
    return said('own');
  });
}
