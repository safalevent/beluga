import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDenied } from '../shares.js';
import { isSyncIgnored, type Stat } from './plan.js';

/** A folder's files and folders by path ("a/b.txt"), as far as `max` entries go. */
export interface Scan {
  readonly tree: Map<string, Stat>;
  readonly truncated: boolean;
}

/**
 * Walk `root`: every file and folder sync carries, by its path from there. Secrets (.env files,
 * keys), `.git` and `node_modules`, links and Finder's own files are left out.
 */
export async function scanTree(root: string, max: number): Promise<Scan> {
  const tree = new Map<string, Stat>();
  let truncated = false;
  const walk = async (rel: string): Promise<void> => {
    const dirents = await fs.readdir(rel ? path.join(root, rel) : root, { withFileTypes: true }).catch(() => []);
    for (const d of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (tree.size >= max) {
        truncated = true;
        return;
      }
      const p = rel ? `${rel}/${d.name}` : d.name;
      if (isSyncIgnored(d.name) || isDenied(p) || d.isSymbolicLink()) continue;
      if (!d.isDirectory() && !d.isFile()) continue;
      const st = await fs.stat(path.join(root, p)).catch(() => undefined);
      if (!st) continue;
      tree.set(p, { dir: d.isDirectory(), size: d.isDirectory() ? 0 : st.size, mtime: Math.round(st.mtimeMs) });
      if (d.isDirectory()) await walk(p);
    }
  };
  await walk('');
  return { tree, truncated };
}

/** A name not taken in `dir`: "report.pdf", else "report 2.pdf", "report 3.pdf"… */
export async function freeName(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 10_000; i++) {
    const candidate = path.join(dir, i === 1 ? name : `${stem} ${i}${ext}`);
    if (!(await fs.lstat(candidate).catch(() => undefined))) return candidate;
  }
  throw new Error(`No free name for ${name}`);
}

/** The Trash folder: ~/.Trash on a Mac, the freedesktop Trash on Linux, Beluga's own elsewhere. */
export function trashDir(): string {
  const home = process.env.HOME || os.homedir();
  if (process.platform === 'darwin') return path.join(home, '.Trash');
  if (process.platform === 'linux') return path.join(home, '.local', 'share', 'Trash', 'files');
  return path.join(home, '.beluga', 'trash');
}

/**
 * Move a file or folder to the Trash (never deleted outright): it can be put back from there.
 * Another disk's file is copied into the Trash first, then removed.
 */
export async function moveToTrash(abs: string, trash = trashDir()): Promise<string> {
  await fs.mkdir(trash, { recursive: true });
  const to = await freeName(trash, path.basename(abs));
  try {
    await fs.rename(abs, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await fs.cp(abs, to, { recursive: true, preserveTimestamps: true });
    await fs.rm(abs, { recursive: true, force: true });
  }
  return to;
}
