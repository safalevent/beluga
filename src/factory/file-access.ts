import { realpathSync } from 'node:fs';
import path from 'node:path';
import { isNeverSent, isSecretPath } from '../core/shares.js';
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

export const HOLDS_A_SECRET = 'That file holds a secret, so it stays on the factory.';

/** The file calls that list or search folders: only inside items and projects. */
const LISTS = new Set(['files.browseTo', 'files.enter', 'files.loadDir', 'files.listLocal', 'files.searchNames', 'files.listNames', 'files.searchContent', 'files.setStartFolder', 'files.places']);

/**
 * What opening a file an agent named asks for: what is at a path, and the file's bytes. They take any
 * path, so a member gets them only inside items and projects they may see, wherever a link leads,
 * and never a secret's bytes.
 */
const LOOKS = new Set(['local.statFiles', 'local.listDirs']);
const BYTES = new Set(['machines.download.piece', 'machines.download.thumb']);
const byWholePath = (method: string): boolean => LOOKS.has(method) || BYTES.has(method);

const isFileCall = (method: string): boolean => method.startsWith('files.') || byWholePath(method);

/** Where it really is, by its nearest folder that is there. */
function realOf(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    const up = path.dirname(file);
    return up === file ? file : path.join(realOf(up), path.basename(file));
  }
}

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
  const whole = byWholePath(c.method);
  // "~" and relative paths are the factory's own user's, never an item's. A ".." is read by the OS after
  // the links before it, not as it is written, so what was checked would not be what is opened.
  if (whole && c.args.flat().some((a) => typeof a === 'string' && (!path.isAbsolute(a) || a.split(/[\\/]/).includes('..')))) return NOT_A_SHARED_FOLDER;
  const named = namedPaths(c.args);
  const paths = whole ? [...new Set([...named, ...named.map(realOf)])] : named;
  if (!paths.length) return undefined;
  if (BYTES.has(c.method) && paths.some((p) => isSecretPath(p, realOf(p)) || isNeverSent(p, realOf(p)))) return HOLDS_A_SECRET;
  const items = state.projects.flatMap((p) => p.workspaces).filter((w) => w.path);
  const roots = state.projects.map((p) => p.root).filter(Boolean);
  for (const file of paths) {
    // The deepest item folder that holds it decides (a worktree may sit inside a project's folder).
    const holds = (folder: string): boolean => inside(file, folder) || (whole && inside(file, realOf(folder)));
    const item = items.filter((w) => holds(w.path)).sort((a, b) => b.path.length - a.path.length)[0];
    if (item) {
      if (!maySee(c.owned(item), c.peer)) return 'That isn’t on this factory.';
      continue;
    }
    if ((LISTS.has(c.method) || whole) && !roots.some(holds)) return NOT_A_SHARED_FOLDER;
  }
  return undefined;
}
