import path from 'node:path';
import type { DomainState } from '../core/store.js';
import type { OwnedLike } from '../shared/factory.js';
import { maySee } from '../shared/factory.js';
import type { Workspace } from '../workspaces/types.js';

/**
 * The files a member may see on a factory (BLG-1664), checked on the factory side: the client's own
 * filter is never trusted. A path names an item's folder (its worktree) or a project's main folder.
 * Inside an item they may not see (someone else's Private): it isn't there for them. For the calls
 * that list or search folders, a path outside every item and project is refused too, so a member
 * can't browse the factory's own disk. Admins see everything.
 */

export const NOT_A_SHARED_FOLDER = 'That folder isn’t one you can see on this factory: only your items’ folders, items shared with you and its projects.';

/** The file calls that list or search folders: only inside items and projects. */
const LISTS = new Set(['files.browseTo', 'files.enter', 'files.loadDir', 'files.listLocal', 'files.searchNames', 'files.searchContent', 'files.setStartFolder', 'files.places']);

const isFileCall = (method: string): boolean => method.startsWith('files.');

/** Every absolute path a call names (in any string argument, one level into objects and arrays). */
function namedPaths(args: readonly unknown[], depth = 0): string[] {
  const out: string[] = [];
  for (const a of args) {
    if (typeof a === 'string' && path.isAbsolute(a)) out.push(path.resolve(a));
    else if (depth < 2 && a && typeof a === 'object') out.push(...namedPaths(Array.isArray(a) ? a : Object.values(a), depth + 1));
  }
  return out;
}

const inside = (file: string, folder: string): boolean => {
  const rel = path.relative(path.resolve(folder), file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export interface FileCheck {
  readonly method: string;
  readonly args: readonly unknown[];
  readonly peer: string;
  readonly admin: boolean;
  /** An item's owner, access and whom they let in (AccessBook.owned). */
  readonly owned: (w: Workspace) => OwnedLike;
}

/** Why a member may not make this file call on these paths, or undefined: they may. */
export function fileRefuses(state: Pick<DomainState, 'projects'>, c: FileCheck): string | undefined {
  if (c.admin || !isFileCall(c.method)) return undefined;
  const paths = namedPaths(c.args);
  if (!paths.length) return undefined;
  const items = state.projects.flatMap((p) => p.workspaces).filter((w) => w.path);
  const roots = state.projects.map((p) => p.root).filter(Boolean);
  for (const file of paths) {
    // The deepest item folder that holds it decides (a worktree may sit inside a project's folder).
    const item = items.filter((w) => inside(file, w.path)).sort((a, b) => b.path.length - a.path.length)[0];
    if (item) {
      if (!maySee(c.owned(item), c.peer)) return 'That isn’t on this factory.';
      continue;
    }
    if (LISTS.has(c.method) && !roots.some((r) => inside(file, r))) return NOT_A_SHARED_FOLDER;
  }
  return undefined;
}
