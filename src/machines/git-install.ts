import { execFile } from '../core/proc.js';
import { refreshWindowsPath } from '../core/windows-path.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import { GIT_URL, gitRuns } from '../workspaces/git.js';
import { findProgram } from './setup.js';
import { winget } from './setup-model.js';

/** Git on this computer: here or not, and how Beluga can install it (none: only from its page). */
export interface GitProgram {
  readonly here: boolean;
  readonly install?: 'winget';
  readonly url: string;
}

const INSTALL_MS = 15 * 60_000;

const wingetHere = (): string | undefined => (process.platform === 'win32' ? findProgram('winget') : undefined);

export async function gitProgram(): Promise<GitProgram> {
  // Installed somewhere of your own choosing: only Windows' PATH says where.
  await refreshWindowsPath();
  const here = await gitRuns();
  return { here, ...(!here && wingetHere() ? { install: 'winget' as const } : {}), url: GIT_URL };
}

let installing: Promise<GitProgram> | undefined;

/** Install Git for Windows with winget. A second ask while one runs waits for the same one. */
export function installGit(): Promise<GitProgram> {
  installing ??= install().finally(() => (installing = undefined));
  return installing;
}

async function install(): Promise<GitProgram> {
  const file = wingetHere();
  if (!file) throw new Error(`Beluga can’t install Git on ${THIS_COMPUTER} by itself. Get it from ${GIT_URL}`);
  const said = await new Promise<string>((resolve) => {
    execFile(file, [...winget('Git.Git').args], { timeout: INSTALL_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => resolve(err ? `${stdout}${stderr}`.trim() || err.message : ''));
  });
  // Asked of git itself, not winget's exit code: "already installed" is an error to winget. gitRuns finds it off the old PATH.
  const now = await gitProgram();
  if (now.here) return now;
  if (!said) throw new Error('Git was installed, but Beluga can’t find it. Quit Beluga, open it again, then try again.');
  const last = said.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).pop();
  throw new Error(`Git wasn’t installed${last ? `: ${last.slice(0, 200)}` : ''}. Try again, or get it from ${GIT_URL}`);
}
