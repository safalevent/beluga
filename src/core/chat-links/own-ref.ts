import { parseChatRef } from '../../shared/chat-ref.js';
import type { Workspace } from '../../workspaces/types.js';
import type { DomainState } from '../store.js';
import { resolveChat } from './resolve.js';
import { refOf } from './transcript.js';

/** Which of your workspaces an agent means: a chat ref or link, an id, or a name that only one of `named` has. */
export function workspaceIdOf(state: DomainState, selfId: string, ref: string, named: (w: Workspace) => boolean): string | undefined {
  const parsed = parseChatRef(refOf(ref));
  if (parsed) {
    const chat = parsed.owner === selfId ? resolveChat(state, parsed) : undefined;
    return chat?.ownership === 'own' && chat.view?.kind === 'workspace' ? chat.view.id : undefined;
  }
  const all = state.projects.flatMap((p) => p.workspaces);
  const bare = ref.trim().replace(/^(worktree:|ws:)/, '');
  const byName = all.filter((w) => named(w) && w.name.toLowerCase() === bare.toLowerCase());
  return all.find((w) => w.id === bare)?.id ?? (byName.length === 1 ? byName[0]!.id : undefined);
}
