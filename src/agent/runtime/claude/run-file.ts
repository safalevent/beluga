import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { belugaHome } from '../../../core/home.js';

/** `<kind>-<the pid of the Beluga that made it>-<random>`: .json, or .sh for a run's changed variables (live-vars.ts). */
const RUN_FILE = /^(?:(?:mcp|settings)-(\d+)-[\w-]+\.json|vars-(\d+)-[\w-]+\.sh(?:\.tmp)?)$/;

export interface RunFile {
  readonly file: string;
  remove(): void;
}

/**
 * What one Claude Code gets in a file, as it holds a secret (the run's token, what your own settings
 * say) that a command line would show to every process in `ps`. Only you can read it. Under Beluga's
 * home, as the worktree's scratch folder shows on your screens and to friends sharing it, and may
 * not exist. Whoever makes it removes it once that Claude Code has ended, as it's read again meanwhile.
 */
export function writeRunFile(kind: 'mcp' | 'settings', content: unknown, home = belugaHome()): RunFile {
  const dir = runFilesDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${kind}-${process.pid}-${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify(content), { mode: 0o600, flag: 'wx' });
  return { file, remove: () => dropRunFile(file) };
}

/** Remove the ones a Beluga that crashed, or quit with runs going, left there (as the daemon starts). */
export function sweepRunFiles(home = belugaHome()): void {
  let names: string[];
  try {
    names = readdirSync(runFilesDir(home));
  } catch {
    return; // none was ever made
  }
  for (const name of names) {
    const made = RUN_FILE.exec(name);
    const pid = made?.[1] ?? made?.[2];
    if (pid && !alive(Number(pid))) dropRunFile(path.join(runFilesDir(home), name));
  }
}

export const runFilesDir = (home: string): string => path.join(home, 'terminal');

export function dropRunFile(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // The next sweep takes it.
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}
