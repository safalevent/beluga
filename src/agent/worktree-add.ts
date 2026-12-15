import os from 'node:os';
import path from 'node:path';

/** Where a shell command makes git worktrees (`git worktree add <dir>`): read from the command alone, nothing run. Pure. */

const SEPARATORS = /\s*(?:&&|\|\||;|\n|\|)\s*/;
/** `git worktree add` options that take a value. */
const VALUE_FLAGS = new Set(['-b', '-B', '--reason']);

/** Split one shell command into words (quotes respected; nothing expanded). */
function words(segment: string): string[] {
  const out: string[] = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(segment); m; m = re.exec(segment)) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}

const resolveFrom = (base: string, p: string): string | undefined => {
  const expanded = p.replace(/^~(?=$|\/)/, os.homedir());
  if (path.isAbsolute(expanded)) return path.resolve(expanded);
  return base ? path.resolve(base, expanded) : undefined;
};

/**
 * The folders a shell command makes worktrees in, resolved against where it ran (following
 * `cd X &&` and `git -C X`). Paths built from variables are skipped.
 */
export function worktreeAddTargets(command: string, cwd: string): string[] {
  const out: string[] = [];
  let here = cwd;
  for (const segment of command.split(SEPARATORS)) {
    const w = words(segment);
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]!)) w.shift(); // FOO=bar git …
    if (w[0] === 'cd' && w[1]) {
      here = resolveFrom(here, w[1]) ?? here;
      continue;
    }
    if (w[0] !== 'git') continue;
    let i = 1;
    let base = here;
    while (w[i]?.startsWith('-')) {
      if (w[i] === '-C' && w[i + 1]) base = resolveFrom(base, w[i + 1]!) ?? base;
      i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
    }
    if (w[i] !== 'worktree' || w[i + 1] !== 'add') continue;
    i += 2;
    while (i < w.length && w[i]!.startsWith('-')) i += VALUE_FLAGS.has(w[i]!) ? 2 : 1;
    const target = w[i];
    if (!target || /[$`]/.test(target)) continue;
    const resolved = resolveFrom(base, target);
    if (resolved) out.push(resolved);
  }
  return out;
}
