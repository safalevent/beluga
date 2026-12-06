import { existsSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FsEntry } from '../protocol.js';

export { localDirKey } from './local-key.js';

/** Folders on this computer, for "/project add" completion (size 1 = git project). */
export function listLocalDirs(dir: string): FsEntry[] {
  const abs = path.resolve(dir.replace(/^~(?=$|\/)/, os.homedir()));
  try {
    return readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        let git = false;
        try {
          git = statSync(path.join(abs, d.name, '.git')).isDirectory();
        } catch {
          git = false;
        }
        return { name: d.name, dir: true, size: git ? 1 : 0 };
      })
      .sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export interface BrowsedDir {
  readonly path: string;
  readonly parent?: string;
  readonly home: string;
  readonly dirs: ReadonlyArray<{ readonly name: string; readonly git: boolean }>;
  /** Windows only: where the picker can jump (home, Documents, each disk's root). */
  readonly places?: ReadonlyArray<{ readonly name: string; readonly path: string }>;
}

/** Home, Documents and every disk root (C:\, D:\ …) that is there now; Windows has no single root to walk up to. */
export function windowsPlaces(home = os.homedir(), exists: (p: string) => boolean = existsSync): Array<{ name: string; path: string }> {
  // shortcut: Documents is home\Documents; a OneDrive-moved Documents isn't found, read the shell folder if people ask.
  const docs = path.join(home, 'Documents');
  const disks = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`).filter((p) => exists(p));
  return [{ name: 'Home', path: home }, ...(exists(docs) ? [{ name: 'Documents', path: docs }] : []), ...disks.map((p) => ({ name: p, path: p }))];
}

// An offline network drive can take seconds to answer: look at the disks at most every 30 s, not on every click.
let places: { at: number; list: Array<{ name: string; path: string }> } | undefined;
export function recentPlaces(home: string, now = Date.now()): Array<{ name: string; path: string }> {
  if (!places || now - places.at > 30_000) places = { at: now, list: windowsPlaces(home) };
  return places.list;
}

/**
 * A folder for a browser's folder picker (it can't see this computer's): its absolute path, its
 * parent, home, and the folders in it (git repositories first, hidden ones left out). A folder
 * that can't be read shows empty; one that isn't there falls back to home.
 */
export function browseDir(dir?: string): BrowsedDir {
  const home = os.homedir();
  let abs = path.resolve((dir ?? '~').replace(/^~(?=$|[\\/])/, home));
  try {
    if (!statSync(abs).isDirectory()) abs = path.dirname(abs);
  } catch {
    abs = home;
  }
  const parent = path.dirname(abs);
  const dirs = listLocalDirs(abs)
    .filter((d) => !d.name.startsWith('.'))
    .map((d) => ({ name: d.name, git: d.size === 1 }));
  return { path: abs, ...(parent !== abs ? { parent } : {}), home, dirs, ...(process.platform === 'win32' ? { places: recentPlaces(home) } : {}) };
}

/** Open a folder (or file, or URL) with the system's default app. */
export { systemOpen as openWithSystem } from './os-open.js';
