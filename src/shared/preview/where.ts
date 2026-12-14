/**
 * Which worktree a preview is of when it names one (`in: …`, shared/preview/ref.ts): a chat that
 * works in worktrees through its threads, or Your Mac, shows what was built there. The window and
 * the daemon find it the same way, and only among this Mac's own projects. Browser-safe.
 */

/** What finding one needs of a workspace and its project (the store's projects have it). */
export interface WhereWorkspace {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind: string;
  readonly branch?: string;
  readonly archived?: boolean;
}
export interface WhereProject {
  readonly id: string;
  readonly name: string;
  readonly root: string;
  readonly workspaces: readonly WhereWorkspace[];
}

const norm = (s: string): string => s.trim().toLowerCase();

/**
 * The workspace `name` means: its id (a thread's id is its worktree's), else a worktree's name or
 * branch (one not archived first), else a project's name (its main folder).
 */
export function findWorkspace(projects: readonly WhereProject[], name: string): WhereWorkspace | undefined {
  const want = norm(name);
  if (!want) return undefined;
  const all = projects.flatMap((p) => p.workspaces);
  const byId = all.find((w) => w.id === name.trim());
  if (byId) return byId;
  const live = (w: WhereWorkspace): boolean => !w.archived;
  const named = (w: WhereWorkspace): boolean => norm(w.name) === want || (w.branch !== undefined && (norm(w.branch) === want || norm(w.branch.split('/').pop() ?? '') === want));
  const worktree = all.find((w) => w.kind === 'worktree' && live(w) && named(w)) ?? all.find((w) => named(w) && live(w)) ?? all.find(named);
  if (worktree) return worktree;
  const project = projects.find((p) => p.root && norm(p.name) === want);
  return project?.workspaces.find((w) => w.kind === 'main') ?? project?.workspaces.find((w) => w.path === project.root);
}
