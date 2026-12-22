import type { Project, Workspace } from '../../workspaces/types.js';

/**
 * What Archive or Delete of a workspace puts away. A person manages chats, and a chat's worktrees are
 * Beluga's to manage: on the only worktree a chat works in, it is the whole chat, or the chat would
 * stay behind to be put away a second time. One of several goes alone, as the chat still works in the
 * others. A worktree whose chat is gone or archived is on its own. Pure and browser-safe.
 */
export function putAwayIdOf(projects: readonly Project[], id: string): string {
  const all: readonly Workspace[] = projects.flatMap((p) => p.workspaces);
  const ws = all.find((w) => w.id === id);
  if (ws?.kind !== 'worktree' || ws.archived || ws.chat === undefined) return id;
  const chat = all.find((w) => w.id === ws.chat);
  if (!chat || chat.archived || chat.kind !== 'chat') return id;
  return all.some((w) => w.id !== id && w.chat === chat.id && !w.archived) ? id : chat.id;
}
