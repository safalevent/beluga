import type { Session } from '../core/session.js';
import { NEEDS_GIT_WORKTREES } from '../shared/copy-choice.js';

/**
 * What a Plastic-mode project (no git) can't do: refused with the one line that says how (for a
 * project, or the project of a worktree). Its screens hide these too.
 */
export function needsGit(s: Session, at: { readonly projectId?: string | undefined; readonly workspaceId?: string | undefined }): void {
  const manager = s.workspaces?.manager;
  const projectId = at.projectId ?? (at.workspaceId ? manager?.find(at.workspaceId)?.projectId : undefined);
  if (projectId && manager?.list.find((p) => p.id === projectId)?.plastic?.native) throw new Error(NEEDS_GIT_WORKTREES);
}
