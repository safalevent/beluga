import { type Dirent, existsSync, realpathSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { folderSize } from './disk.js';

/**
 * Folders where Beluga keeps worktrees and chats that nothing knows any more (BLG-1712): no record, and
 * no git in them. They are only ever listed; a person removes them. Anything that could still be
 * somebody's stays out of the list: a folder with git in it (a worktree of a project taken out of Beluga,
 * a repository an agent made), a link, one changed lately (it may be on its way), one Beluga sets aside.
 */

const DAY_MS = 86_400_000;
/** How deep a chat's folder is looked through for git: an agent makes its worktrees near the top. */
const GIT_DEPTH = 3;
/** More than this in one place: the rest shows once these are gone. */
const MOST = 200;
const SIZE_MS = 10_000;

export interface LostFolder {
  readonly path: string;
  readonly bytes?: number;
  /** Last changed (epoch ms). */
  readonly at: number;
}

export interface LostWhere {
  /** Holds a folder per project, each with its worktrees. */
  readonly worktrees: string;
  /** Holds a folder per chat. */
  readonly chats: string;
  /** Every folder Beluga knows: records (archived ones too), git's worktrees, ones being made. */
  readonly known: readonly string[];
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

const foldersIn = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[]);
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(dir, e.name));
};

/** Git in it, near the top. A folder that can't be read counts: nobody can say what is in there. */
async function holdsGit(dir: string, depth: number): Promise<boolean> {
  if (existsSync(path.join(dir, '.git'))) return true;
  if (depth === 0) return false;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => undefined);
  if (!entries) return true;
  for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules' && (await holdsGit(path.join(dir, e.name), depth - 1))) return true;
  return false;
}

/** The lost folders now, without their sizes. */
async function find(where: LostWhere, now: number): Promise<LostFolder[]> {
  const known = [...new Set(where.known.map(real))];
  const knows = (dir: string): boolean => known.some((k) => k === dir || k.startsWith(dir + path.sep) || dir.startsWith(k + path.sep));
  const projects = await foldersIn(where.worktrees);
  const all = [...(await Promise.all(projects.map(foldersIn))).flat(), ...(await foldersIn(where.chats))];
  const out: LostFolder[] = [];
  for (const dir of all.map(real)) {
    if (out.length >= MOST) break;
    if (knows(dir)) continue;
    const at = await stat(dir).then((s) => s.mtimeMs, () => undefined);
    if (at === undefined || now - at < DAY_MS || (await holdsGit(dir, GIT_DEPTH))) continue;
    out.push({ path: dir, at });
  }
  return out;
}

/** The lost folders with their sizes, measured one at a time (a size that takes too long is left out). */
export async function lostFolders(where: LostWhere, now = Date.now()): Promise<LostFolder[]> {
  const out: LostFolder[] = [];
  for (const f of await find(where, now)) {
    const bytes = await folderSize(f.path, SIZE_MS).catch(() => undefined);
    out.push({ ...f, ...(bytes !== undefined ? { bytes } : {}) });
  }
  return out;
}

/** Of the folders asked, those still lost now: only these may be removed. */
export async function stillLost(where: LostWhere, asked: readonly string[], now = Date.now()): Promise<string[]> {
  const wanted = new Set(asked);
  return (await find(where, now)).map((f) => f.path).filter((p) => wanted.has(p));
}
