import { mentionHandle } from '../shared/place-mentions.js';
import { workspaceMentions } from './mentions.js';
import type { DomainState } from './store.js';

/** `selfId`: your own name isn't someone else's (a factory's Beluga goes by the factory's name). */
export type NamesState = { readonly selfId: string; readonly projects: DomainState['projects']; readonly peers: DomainState['peers']; readonly friends: DomainState['network']['friends'] };

/** Names "@" gives to a person, a project or a worktree before a place (shared/place-mentions.ts). Browser-safe. */
export const takenNames = (s: NamesState): string[] => [
  ...s.friends.map((f) => mentionHandle(f.name)),
  ...s.peers.filter((p) => p.peerId !== s.selfId).map((p) => p.name),
  ...s.projects.filter((p) => p.root).map((p) => p.name),
  ...workspaceMentions(s.projects).map((w) => w.label.slice(1)),
];
