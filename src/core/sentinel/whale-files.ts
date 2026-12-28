import { constants, cpSync, existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeName } from '../../net/mesh/files.js';
import { isSecretPath } from '../shares.js';
import { WORK_DIR, type WhaleFile } from './whale-file-model.js';

/**
 * A whale's own folder: ~/.beluga/sentinel/files/<id>/, the same one at every run. What it makes for
 * the user is anywhere in it; what is its own (scripts it runs again, notes, scratch) is in `work/`.
 * Its runs' agent and scripts read and write it (policy.ts whaleFolder, $WHALE_FILES), and the user
 * sees it on its page. Unlike a run's folder it is never swept. None without a home (tests, the demo).
 */

/** Files listed at most, and how deep: a folder a script filled doesn't slow a run or the page. */
export const WHALE_FILES_MOST = 500;
const DEEPEST = 6;
/** Folders tools fill for themselves: nobody's files. */
const TOOLS_OWN = new Set(['node_modules', '__pycache__', 'venv']);
export const WHALE_FILE_MAX = 64 * 1024 * 1024;

/** Each file as it was: its size and time, by name. */
export type FilesSeen = ReadonlyMap<string, string>;

const inside = (root: string, at: string): boolean => at.startsWith(root + path.sep);

/** A name in the folder ("charts/july.png"): plain parts only, none hidden, none a secret's. */
function partsOf(name: string): string[] | undefined {
  const parts = name.split('/');
  return parts.length <= DEEPEST && parts.every((p) => p !== '' && !p.startsWith('.') && !/[\\\0]/.test(p) && !(process.platform === 'win32' && p.includes(':'))) && !isSecretPath(name) ? parts : undefined;
}

export class WhaleFiles {
  constructor(private readonly dir: string | null) {}

  /** Where a whale's folder is, made or not (none in memory). */
  folder(id: string): string | undefined {
    return this.dir ? path.join(this.dir, 'sentinel', 'files', safeName(id)) : undefined;
  }

  /** The same, made when it isn't there yet (none: in memory, or the disk said no). */
  make(id: string): string | undefined {
    const dir = this.folder(id);
    if (!dir) return undefined;
    try {
      mkdirSync(path.join(dir, WORK_DIR), { recursive: true, mode: 0o700 });
      return dir;
    } catch {
      return undefined;
    }
  }

  /** Its files, newest first. Links and hidden files are left out. */
  list(id: string): WhaleFile[] {
    const root = this.folder(id);
    if (!root) return [];
    const out: WhaleFile[] = [];
    const walk = (dir: string, prefix: string, depth: number): void => {
      let names;
      try {
        names = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      // The user's own before its work folder, so a full work folder never hides them.
      for (const e of [...names].sort((a, b) => Number(!prefix && a.name === WORK_DIR) - Number(!prefix && b.name === WORK_DIR))) {
        if (out.length >= WHALE_FILES_MOST) return;
        const name = `${prefix}${e.name}`;
        if (!partsOf(name)) continue;
        if (e.isDirectory()) {
          if (depth < DEEPEST && !TOOLS_OWN.has(e.name)) walk(path.join(dir, e.name), `${name}/`, depth + 1);
          continue;
        }
        if (!e.isFile()) continue;
        try {
          const st = lstatSync(path.join(dir, e.name));
          out.push({ name, size: st.size, at: Math.round(st.mtimeMs), ...(name.startsWith(`${WORK_DIR}/`) ? { work: true as const } : {}) });
        } catch {
          // Gone meanwhile.
        }
      }
    };
    walk(root, '', 1);
    return out.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  }

  /** Where one of its files is: really in its folder, whatever links are on the way. */
  pathOf(id: string, name: string): string | undefined {
    const root = this.folder(id);
    const parts = partsOf(name);
    if (!root || !parts) return undefined;
    try {
      const real = realpathSync.native(path.join(root, ...parts));
      return inside(realpathSync.native(root), real) && lstatSync(real).isFile() ? real : undefined;
    } catch {
      return undefined;
    }
  }

  read(id: string, name: string): { readonly bytes: Uint8Array; readonly at: number } | undefined {
    const file = this.pathOf(id, name);
    if (!file) return undefined;
    try {
      const st = lstatSync(file);
      return st.size > WHALE_FILE_MAX ? undefined : { bytes: readFileSync(file), at: Math.round(st.mtimeMs) };
    } catch {
      return undefined;
    }
  }

  /** A file that came with it from another computer. Never through a link. → whether it was kept. */
  write(id: string, name: string, bytes: Uint8Array): boolean {
    const root = this.make(id);
    const parts = partsOf(name);
    if (!root || !parts) return false;
    const file = path.join(root, ...parts);
    try {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const real = realpathSync.native(path.dirname(file));
      const home = realpathSync.native(root);
      if (real !== home && !inside(home, real)) return false;
      const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), 0o600);
      try {
        writeFileSync(fd, bytes);
      } finally {
        closeSync(fd);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Whether its folder is there and can be looked into: an empty list of one that can't says nothing. */
  readable(id: string): boolean {
    const root = this.folder(id);
    try {
      return root !== undefined && Array.isArray(readdirSync(root));
    } catch {
      return false;
    }
  }

  /** All of it goes: a copy that was only here for a while. */
  clear(id: string): void {
    const root = this.folder(id);
    if (root) rmSync(root, { recursive: true, force: true });
  }

  /** One of its files was deleted on another computer of yours. */
  remove(id: string, name: string): void {
    const file = this.pathOf(id, name);
    if (file) rmSync(file, { force: true });
  }

  seen(id: string): FilesSeen {
    return new Map(this.list(id).map((f) => [f.name, `${f.size}:${f.at}`]));
  }

  /** What it made or changed for the user since: its own work is not told. */
  since(id: string, before: FilesSeen): WhaleFile[] {
    return this.list(id).filter((f) => !f.work && before.get(f.name) !== `${f.size}:${f.at}`);
  }

  /**
   * It was deleted: its files go to a folder of the user's, never away with it. → where, when there
   * were any. What can't be moved stays where it is.
   */
  handOver(id: string, to: () => string): string | undefined {
    const root = this.folder(id);
    if (!root || !existsSync(root)) return undefined;
    try {
      if (!hasFiles(root)) {
        rmSync(root, { recursive: true, force: true });
        return undefined;
      }
      const dest = to();
      mkdirSync(path.dirname(dest), { recursive: true });
      try {
        renameSync(root, dest);
      } catch {
        // Another disk: copied whole first.
        cpSync(root, dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
        rmSync(root, { recursive: true, force: true });
      }
      return dest;
    } catch {
      return undefined;
    }
  }
}

/** Anything at all in it but empty folders, hidden files too. */
const hasFiles = (dir: string): boolean => readdirSync(dir, { withFileTypes: true }).some((e) => (e.isDirectory() ? hasFiles(path.join(dir, e.name)) : true));
