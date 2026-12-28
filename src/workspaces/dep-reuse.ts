import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type CloneResult, LEAVE_OUT_DEPTH, canClone, cloneEntries } from './clone-tree.js';
import { findMentions } from './path-mentions.js';
import { installedAsLocked } from './setup-clone.js';
import { baseInterpreterThere, moveVenv } from './venv-move.js';

/**
 * A new worktree's dependencies, reused from a checkout that already installed them (BLG-1065):
 * node_modules for npm, pnpm, yarn and bun, and Python venvs, cloned copy-on-write (seconds, no
 * extra space) from the main folder or another worktree whose lockfile is the very same, instead of
 * downloading and unpacking it all again. Setup still runs after this: each package manager checks
 * what it finds against its lockfile and finishes in seconds (npm ci, which would throw it all
 * away, runs the package's own install scripts instead: setup-clone.ts).
 *
 * Nothing is reused that can't be shown to fit: the lockfile must be byte for byte the same, the
 * other checkout must have finished installing it, and no file in what's cloned may name the other
 * checkout (a venv's are moved to the new one, venv-move.ts). Whatever falls short is left to setup.
 */

/** A package manager's lockfile, and what in node_modules shows it finished installing. */
interface NodeLock {
  readonly file: string;
  readonly manager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  readonly installed: (pkg: string, lock: string) => boolean;
}

const has = (dir: string, ...rel: string[]): boolean => existsSync(path.join(dir, ...rel));

const NODE_LOCKS: readonly NodeLock[] = [
  { file: 'package-lock.json', manager: 'npm', installed: (pkg, lock) => installedAsLocked(pkg, lock) },
  { file: 'npm-shrinkwrap.json', manager: 'npm', installed: (pkg, lock) => installedAsLocked(pkg, lock) },
  { file: 'pnpm-lock.yaml', manager: 'pnpm', installed: (pkg) => has(pkg, 'node_modules', '.modules.yaml') },
  // Yarn 1's record, or Yarn 2+'s with node_modules (Plug'n'Play has no node_modules to reuse).
  { file: 'yarn.lock', manager: 'yarn', installed: (pkg) => has(pkg, 'node_modules', '.yarn-integrity') || has(pkg, 'node_modules', '.yarn-state.yml') },
  { file: 'bun.lock', manager: 'bun', installed: (pkg) => readdirSafe(path.join(pkg, 'node_modules')).some((n) => !n.startsWith('.')) },
  { file: 'bun.lockb', manager: 'bun', installed: (pkg) => readdirSafe(path.join(pkg, 'node_modules')).some((n) => !n.startsWith('.')) },
];

/** What a Python project declares its packages in: all of them, where there, must be the same. */
const PY_DECLARES = /^(requirements[\w.-]*\.(txt|in)|constraints[\w.-]*\.txt|pyproject\.toml|uv\.lock|poetry\.lock|pdm\.lock|Pipfile|Pipfile\.lock|setup\.py|setup\.cfg|\.python-version)$/;

/** Caches inside node_modules: made again by the tools that use them, and some name the folder they ran in. */
const NODE_CACHES = new Set(['.cache', '.vite', '.vite-temp', '.vitest', '.vitest-cache', '.turbo', '.parcel-cache', '.eslintcache', '.astro', '.svelte-kit']);

const SKIP = new Set(['node_modules', '.git', '.beluga', '.venv', 'venv', '__pycache__']);
/** How deep packages (lockfiles, venvs) are looked for. */
const DEPTH = 3;

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** The real folders in it (no links), from the listing alone: one lstat for each file held the engine up for a second in a big checkout. */
function foldersIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [e.name] : []));
  } catch {
    return [];
  }
}

const read = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

const isRealDir = (p: string): boolean => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Folders under `root` (its own path "" too) down to `depth`, without dependency and git folders. */
function foldersOf(root: string, depth = DEPTH): string[] {
  const out = [''];
  let level = [''];
  for (let d = 0; d < depth; d++) {
    level = level.flatMap((rel) =>
      foldersIn(path.join(root, rel))
        .filter((n) => !SKIP.has(n) && !n.startsWith('.'))
        .map((n) => (rel ? `${rel}/${n}` : n)),
    );
    out.push(...level);
  }
  return out;
}

const join = (root: string, rel: string, ...more: string[]): string => path.join(root, ...rel.split('/').filter(Boolean), ...more);

export interface Reused {
  readonly kind: 'node' | 'python';
  /** The package's folder in the worktree ("" for its top), and what was cloned there. */
  readonly at: string;
  readonly folders: readonly string[];
  /** The lockfile (or files) that matched, and the package manager. */
  readonly because: string;
  readonly manager: string;
  /** The checkout it came from. */
  readonly from: string;
}

export interface ReuseResult {
  readonly reused: readonly Reused[];
  /** Why something that could have been reused wasn't (for the setup's terminal). */
  readonly passed: readonly string[];
}

/** node_modules folders of the package at `rel` in `source`: its own and its workspace members', not other packages' with lockfiles of their own. */
function nodeModulesOf(source: string, rel: string, otherRoots: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (at: string, depth: number): void => {
    if (has(join(source, at, 'node_modules')) && isRealDir(join(source, at, 'node_modules'))) out.push(at ? `${at}/node_modules` : 'node_modules');
    if (depth >= DEPTH + 1) return;
    for (const n of foldersIn(join(source, at))) {
      const child = at ? `${at}/${n}` : n;
      if (SKIP.has(n) || n.startsWith('.') || otherRoots.includes(child)) continue;
      walk(child, depth + 1);
    }
  };
  walk(rel, 0);
  return out;
}

/** Drop the caches in cloned node_modules folders. */
async function dropNodeCaches(dir: string, folders: readonly string[]): Promise<void> {
  await Promise.all(folders.flatMap((nm) => readdirSafe(join(dir, nm)).filter((n) => NODE_CACHES.has(n)).map((n) => rm(join(dir, nm, n), { recursive: true, force: true }))));
}

const remove = (dir: string, folders: readonly string[]): Promise<unknown> => Promise.all(folders.map((f) => rm(join(dir, f), { recursive: true, force: true })));

/**
 * A package's own app builds (React Native's Android and iOS native builds, made by building the
 * app, never by installing it): a fresh install doesn't have them, so when they name another
 * checkout they're dropped and made again by the next build, and the rest is still reused.
 */
const APP_BUILD = /^(.*?\/(?:android\/(?:\.cxx|build|\.gradle|\.externalNativeBuild)|ios\/build))\//;

/**
 * Look through cloned `folders` for anything that names one of `checkouts` (so it would run, build
 * or install there): app builds that do are dropped; anything else that does means → why not.
 */
async function namesCheckout(dir: string, folders: readonly string[], checkouts: readonly string[]): Promise<string | undefined> {
  const roots = [...new Set(checkouts.flatMap(spellingsOf))];
  for (const f of folders) {
    const m = await findMentions(join(dir, f), roots);
    const drop = new Set<string>();
    for (const rel of [...m.files, ...m.links.map((l) => l.rel)]) {
      const build = APP_BUILD.exec(rel)?.[1];
      if (!build) return `${f}/${rel} names another checkout of the project`;
      drop.add(build);
    }
    await remove(join(dir, f), [...drop]);
  }
  return undefined;
}

/**
 * How a checkout's path is written down: as it is, resolved, in a file:// URL (a space is %20
 * there), and on Windows with forward slashes (C:/code/app) and as JSON writes it (C:\\code\\app) too.
 */
function spellingsOf(c: string): string[] {
  const out = [c, realOr(c)];
  for (const p of [...out]) {
    const url = pathToFileURL(p).pathname;
    if (url !== p) out.push(url);
    if (p.includes('\\')) out.push(p.replace(/\\/g, '/'), p.replace(/\\/g, '\\\\'));
  }
  return [...new Set(out)];
}

function realOr(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

/** Copies `entries` of one checkout into another, at the same places (clone-tree.ts cloneEntries). */
export type Copier = (from: string, to: string, entries: readonly string[]) => Promise<CloneResult>;

export interface ReuseOptions {
  readonly platform?: NodeJS.Platform;
  /** Every checkout of the project but the new one (sources and the rest): nothing reused may name one. */
  readonly checkouts?: readonly string[];
  /** Whether a source's files can be cloned into the worktree (clone-tree.ts canClone, by default). */
  readonly clones?: (from: string, to: string) => Promise<boolean>;
  /** How they're copied (copy-on-write clones, by default; tests on a disk without them copy). */
  readonly copy?: Copier;
}

/** Node packages in `dir` (the new worktree) with no node_modules, reused from the first of `sources` that fits. */
async function reuseNode(dir: string, sources: readonly string[], checkouts: readonly string[], clones: (from: string) => Promise<boolean>, copy: Copier): Promise<ReuseResult> {
  const reused: Reused[] = [];
  const passed: string[] = [];
  const roots = foldersOf(dir).flatMap((rel) => {
    const lock = NODE_LOCKS.find((l) => has(join(dir, rel, l.file)));
    return lock ? [{ rel, lock }] : [];
  });
  for (const { rel, lock } of roots) {
    if (has(join(dir, rel, 'node_modules'))) continue;
    const text = read(join(dir, rel, lock.file));
    const what = rel ? `${rel}/node_modules` : 'node_modules';
    const source = await firstSource(sources, async (s) => read(join(s, rel, lock.file)) === text && isRealDir(join(s, rel, 'node_modules')) && lock.installed(join(s, rel), text!) && (await clones(s)));
    if (!source) continue;
    const others = roots.map((r) => r.rel).filter((r) => r !== rel);
    const folders = nodeModulesOf(source, rel, others).filter((nm) => isRealDir(join(dir, path.posix.dirname(nm))) && !has(join(dir, nm)));
    if (!folders.length) continue;
    // Whatever goes wrong from here, what was copied goes again: never anything unchecked left behind.
    try {
      const cloned = await copy(source, dir, folders);
      if (!cloned.ok) {
        await remove(dir, folders);
        passed.push(`${what} not reused: the copy failed (${cloned.error ?? 'no reason given'}), so setup installs it`);
        continue;
      }
      await dropNodeCaches(dir, folders);
      const named = await namesCheckout(dir, folders, checkouts);
      if (named) {
        await remove(dir, folders);
        passed.push(`${what} not reused: ${named}, so setup installs it`);
        continue;
      }
      reused.push({ kind: 'node', at: rel, folders, because: lock.file, manager: lock.manager, from: source });
    } catch (err) {
      await remove(dir, folders).catch(() => undefined);
      passed.push(`${what} not reused: ${err instanceof Error ? err.message : String(err)}, so setup installs it`);
    }
  }
  return { reused, passed };
}

/** Python venvs `sources` have that `dir` doesn't, reused where the packages they're made from are the same. */
async function reusePython(dir: string, sources: readonly string[], checkouts: readonly string[], clones: (from: string) => Promise<boolean>, copy: Copier, platform: NodeJS.Platform): Promise<ReuseResult> {
  const reused: Reused[] = [];
  const passed: string[] = [];
  const declared = (root: string, rel: string): Map<string, string | undefined> => new Map(readdirSafe(join(root, rel)).filter((n) => PY_DECLARES.test(n)).map((n) => [n, read(join(root, rel, n))]));
  const done = new Set<string>();
  for (const source of sources) {
    // Venvs as deep as an instant copy leaves them out (clone-tree.ts leaveOut), so each one left out can come back.
    for (const rel of foldersOf(source, LEAVE_OUT_DEPTH - 1)) {
      for (const name of ['.venv', 'venv']) {
        const venv = rel ? `${rel}/${name}` : name;
        if (done.has(venv) || has(join(dir, venv)) || !isRealDir(join(dir, rel)) || !has(join(source, venv, 'pyvenv.cfg')) || !isRealDir(join(source, venv))) continue;
        // The very same packages declared, and at least one file declaring them.
        const want = declared(dir, rel);
        const there = declared(source, rel);
        if (!want.size || want.size !== there.size || [...want].some(([n, t]) => there.get(n) !== t)) continue;
        if (!baseInterpreterThere(join(source, venv)) || !(await clones(source))) continue;
        done.add(venv);
        const cloned = await copy(source, dir, [venv]).catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        if (!cloned.ok) {
          await remove(dir, [venv]).catch(() => undefined);
          passed.push(`${venv} not reused: the copy failed (${cloned.error ?? 'no reason given'}), so setup makes it`);
          continue;
        }
        const moved = await moveVenv(join(dir, venv), source, dir, platform).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
        // Moved from its own checkout, it must not name any other either.
        const why = moved ?? (await namesCheckout(dir, [venv], checkouts.filter((c) => c !== source)).catch((err: unknown) => (err instanceof Error ? err.message : String(err))));
        if (why) {
          await remove(dir, [venv]);
          passed.push(`${venv} not reused: ${why}, so setup makes it`);
          continue;
        }
        reused.push({ kind: 'python', at: rel, folders: [venv], because: [...want.keys()].sort().join(', '), manager: 'venv', from: source });
      }
    }
  }
  return { reused, passed };
}

async function firstSource(sources: readonly string[], fits: (s: string) => Promise<boolean>): Promise<string | undefined> {
  for (const s of sources) if (await fits(s)) return s;
  return undefined;
}

/**
 * Reuse what `sources` (other checkouts of the same project: the main folder first) installed,
 * where it fits, into the new worktree at `dir`. Never touches what `dir` has already.
 */
export async function reuseDependencies(dir: string, sources: readonly string[], opts: ReuseOptions = {}): Promise<ReuseResult> {
  const platform = opts.platform ?? process.platform;
  const others = sources.filter((s) => path.resolve(s) !== path.resolve(dir) && existsSync(s));
  if (!others.length) return { reused: [], passed: [] };
  const known = new Map<string, boolean>();
  const clones = async (from: string): Promise<boolean> => {
    if (!known.has(from)) known.set(from, opts.clones ? await opts.clones(from, dir) : (await canClone(from, dir, platform)).ok);
    return known.get(from)!;
  };
  const copy: Copier = opts.copy ?? ((from, to, entries) => cloneEntries(from, to, entries, { platform }));
  const checkouts = [...new Set([...others, ...(opts.checkouts ?? [])])].filter((c) => path.resolve(c) !== path.resolve(dir));
  const node = await reuseNode(dir, others, checkouts, clones, copy);
  const python = await reusePython(dir, others, checkouts, clones, copy, platform);
  return { reused: [...node.reused, ...python.reused], passed: [...node.passed, ...python.passed] };
}

/**
 * A copy that came with node_modules (an instant copy with caches, a fork): any of them that names
 * another checkout of the project goes, for setup to install it again (with what's reused checked,
 * as above). → the folders that went.
 */
export async function scrubCopiedDeps(dir: string, checkouts: readonly string[]): Promise<string[]> {
  const others = checkouts.filter((c) => path.resolve(c) !== path.resolve(dir));
  const lockRoots = foldersOf(dir).filter((rel) => NODE_LOCKS.some((l) => has(join(dir, rel, l.file))));
  const gone: string[] = [];
  for (const rel of lockRoots) {
    const folders = nodeModulesOf(dir, rel, lockRoots.filter((r) => r !== rel));
    if (!folders.length) continue;
    await dropNodeCaches(dir, folders);
    const named = await namesCheckout(dir, folders, others).catch(() => 'it couldn’t be checked');
    if (named) {
      await remove(dir, folders);
      gone.push(...folders);
    }
  }
  return gone;
}

/** Take back what was reused (setup failed with it: it runs again from scratch). */
export function undoReuse(dir: string, reused: readonly Reused[]): Promise<unknown> {
  return remove(
    dir,
    reused.flatMap((r) => r.folders),
  );
}
