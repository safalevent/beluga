import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isSecretPath, lookAhead } from '../core/shares.js';

/**
 * Artifacts of a command run on another place (BLG-1668): the files it made that you asked for
 * (test reports, a build), by path or glob in the worktree there, brought back into the worktree's
 * scratch folder here. Capped in count and size; secrets and anything outside the worktree never go.
 */

export interface Artifact {
  /** Its path in the worktree (forward slashes). */
  readonly path: string;
  /** Its bytes, base64. */
  readonly data: string;
  readonly size: number;
}

export interface ArtifactsOut {
  readonly files: readonly Artifact[];
  /** What matched but didn't come, and why ("over 10 MB", "a secret"). */
  readonly skipped: ReadonlyArray<{ readonly path: string; readonly why: string }>;
}

export interface ArtifactCap {
  readonly fileBytes: number;
  readonly totalBytes: number;
  readonly files: number;
}

export const ARTIFACT_CAP: ArtifactCap = { fileBytes: 10 * 1024 * 1024, totalBytes: 25 * 1024 * 1024, files: 200 };
const WALK_MAX = 20_000;
const sizeWords = (b: number): string => (b >= 1024 * 1024 ? `${Math.round(b / 1024 / 1024)} MB` : `${Math.max(1, Math.ceil(b / 1024))} KB`);
const NEVER = new Set(['.git']);

/** A pattern stays inside the worktree: relative, no `..`. */
export function checkPattern(p: string): string {
  const clean = p.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.split('/').includes('..')) throw new Error(`An artifact is a path or glob inside the worktree: ${p}`);
  return clean;
}

/** `*` within a name, `**` across folders, `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      out += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}(?:/.*)?$`);
}

async function walk(root: string, wantsModules: boolean): Promise<string[]> {
  const found: string[] = [];
  const queue = [''];
  while (queue.length && found.length < WALK_MAX) {
    const rel = queue.shift()!;
    const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (NEVER.has(e.name) || (e.name === 'node_modules' && !wantsModules)) continue;
        queue.push(at);
      } else if (e.isFile()) found.push(at);
    }
  }
  return found;
}

/** The files in `root` that `patterns` name, within the caps. */
export async function collectArtifacts(root: string, patterns: readonly string[], cap: ArtifactCap = ARTIFACT_CAP): Promise<ArtifactsOut> {
  const res = patterns.map((p) => globToRegExp(checkPattern(p)));
  const all = await walk(root, patterns.some((p) => p.includes('node_modules')));
  const files: Artifact[] = [];
  const skipped: Array<{ path: string; why: string }> = [];
  let total = 0;
  for (const rel of all.filter((f) => res.some((r) => r.test(f))).sort()) {
    const full = path.join(root, rel);
    await lookAhead('', [full]);
    if (isSecretPath(full)) {
      skipped.push({ path: rel, why: 'a secret' });
      continue;
    }
    if (files.length >= cap.files) {
      skipped.push({ path: rel, why: `over ${cap.files} files` });
      continue;
    }
    const size = (await fs.stat(full)).size;
    if (size > cap.fileBytes) {
      skipped.push({ path: rel, why: `over ${sizeWords(cap.fileBytes)}` });
      continue;
    }
    if (total + size > cap.totalBytes) {
      skipped.push({ path: rel, why: `past ${sizeWords(cap.totalBytes)} in all` });
      continue;
    }
    total += size;
    files.push({ path: rel, data: (await fs.readFile(full)).toString('base64'), size });
  }
  return { files, skipped };
}

/** Artifacts saved under `dir` (the worktree's scratch here), each at its own path → the paths saved. */
export async function saveArtifacts(dir: string, files: readonly Artifact[]): Promise<string[]> {
  const saved: string[] = [];
  for (const f of files) {
    const rel = checkPattern(f.path);
    const to = path.join(dir, rel);
    if (!to.startsWith(path.resolve(dir) + path.sep)) continue;
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.writeFile(to, Buffer.from(f.data, 'base64'));
    saved.push(to);
  }
  return saved;
}
