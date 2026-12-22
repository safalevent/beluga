import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { inGit, tryGit } from './git.js';

/**
 * Files put in a worktree that no commit may take (a member's .env files on a factory): its own
 * agent runs `git add -A`. The repository's exclude file says so, never a change to .gitignore.
 */

const lines = (out: string | undefined): Set<string> => new Set((out ?? '').split('\0').filter(Boolean));
/** Which of these git leaves out of a commit (one at a time: git answers by its exit code, so no name is ever parsed). */
const ignored = async (dir: string, files: readonly string[]): Promise<Set<string>> => {
  const said = await Promise.all(files.map(async (f) => ((await tryGit(dir, ['check-ignore', '-q', '--', f])) === undefined ? [] : [f])));
  return new Set(said.flat());
};
/** A path as one line of an exclude file: from the root, its wildcards plain. */
const line = (rel: string): string => `/${rel.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')}`;

/** Keep these paths (from the worktree's root) out of git → the ones that are: one git tracks, or that a rule keeps in, is left out. */
export async function keepOutOfGit(dir: string, files: readonly string[]): Promise<string[]> {
  if (!files.length || !inGit(dir)) return [];
  const listed = await tryGit(dir, ['--literal-pathspecs', 'ls-files', '-z', '--', ...files]);
  // Git can't say: nothing is known to be safe.
  if (listed === undefined) return [];
  const tracked = lines(listed);
  const free = files.filter((f) => !tracked.has(f));
  if (!free.length) return [];
  // All of them, also what .gitignore names now: the agent can change that file, or go to a branch without it.
  const common = (await tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim();
  if (!common) return [];
  const file = path.join(common, 'info', 'exclude');
  const now = await readFile(file, 'utf8').catch(() => '');
  const had = new Set(now.split('\n'));
  const more = free.map(line).filter((l) => !had.has(l));
  await mkdir(path.dirname(file), { recursive: true });
  if (more.length) await appendFile(file, `${now && !now.endsWith('\n') ? '\n' : ''}${more.join('\n')}\n`);
  const out = await ignored(dir, free);
  return free.filter((f) => out.has(f));
}
