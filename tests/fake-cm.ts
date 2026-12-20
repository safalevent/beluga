import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { CmRunner } from '../src/workspaces/plastic.js';

/** One cm call as a fake saw it. */
export interface CmCall {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly input?: string;
}

/**
 * An in-process cm: `answer` gets each call and returns what cm would print (a thrown Error is cm
 * failing). Every call is kept in `calls`, in order.
 */
export function fakeCm(answer: (args: readonly string[], cwd: string) => string | undefined): { readonly cm: CmRunner; readonly calls: CmCall[] } {
  const calls: CmCall[] = [];
  const cm: CmRunner = async (cwd, args, input) => {
    calls.push({ cwd, args, ...(input !== undefined ? { input } : {}) });
    return answer(args, cwd) ?? '';
  };
  return { cm, calls };
}

/** cm's shelve in a fake: `shelveset create` keeps the paths it was given (under `root`); `apply` lays them in its folder as `root` has them (one not there is deleted). */
export function fakeShelve(root: string, calls: () => readonly CmCall[]): (args: readonly string[], cwd: string) => string {
  let named: string[] = [];
  return (args, cwd) => {
    if (args[1] === 'create') return (named = calls().at(-1)!.input!.split('\n'), 'Created shelve sh:4@game@team');
    if (args[1] !== 'apply') return '';
    for (const rel of named.map((abs) => path.relative(root, abs))) {
      const [from, to] = [path.join(root, rel), path.join(cwd, rel)];
      if (!existsSync(from)) rmSync(to, { force: true });
      else (mkdirSync(path.dirname(to), { recursive: true }), copyFileSync(from, to));
    }
    return '';
  };
}

/** "workspace create" → the words a call starts with, to tell calls apart in a test. */
export const verb = (c: CmCall, n = 2): string => c.args.slice(0, n).join(' ');
