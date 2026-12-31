import { existsSync } from 'node:fs';
import path from 'node:path';

/** Finding the programs Beluga runs (git, gh, cm…), also ones installed after it started: its PATH is the one it began with. */

/** Where Homebrew puts programs: a Mac app started from the Dock gets a PATH without them. */
export const HOMEBREW_BINS = ['/opt/homebrew/bin', '/usr/local/bin'] as const;

/** How a system lists PATH's folders: ";" between them on Windows, ":" elsewhere. */
const pathDirs = (pathEnv: string, platform: NodeJS.Platform): string[] => pathEnv.split(platform === 'win32' ? ';' : ':').filter(Boolean);

/**
 * Where Windows installers put programs: the GitHub CLI's and Git's own installers (for everyone or one
 * user), winget's links, scoop's shims and Chocolatey's bin. A daemon started before an install keeps its old
 * PATH, so gh installed since read as missing and every project showed "Merge to main".
 */
export function windowsBins(env: NodeJS.ProcessEnv = process.env): string[] {
  const join = path.win32.join;
  const home = env.USERPROFILE;
  const local = env.LOCALAPPDATA ?? (home ? join(home, 'AppData', 'Local') : undefined);
  return [
    join(env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI'),
    env['ProgramFiles(x86)'] ? join(env['ProgramFiles(x86)'], 'GitHub CLI') : undefined,
    local ? join(local, 'Programs', 'GitHub CLI') : undefined,
    local ? join(local, 'Microsoft', 'WinGet', 'Links') : undefined,
    join(env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'cmd'),
    env['ProgramFiles(x86)'] ? join(env['ProgramFiles(x86)'], 'Git', 'cmd') : undefined,
    local ? join(local, 'Programs', 'Git', 'cmd') : undefined,
    env.SCOOP ? join(env.SCOOP, 'shims') : home ? join(home, 'scoop', 'shims') : undefined,
    join(env.ProgramData ?? 'C:\\ProgramData', 'chocolatey', 'bin'),
  ].filter((d): d is string => Boolean(d));
}

/**
 * The first `name` on `pathEnv`, else in Homebrew's folders (Windows: its installers' folders), as a full
 * path (undefined: none). On Windows a program is found with the endings PATHEXT lists (gh.exe for "gh"),
 * as cmd finds it.
 */
export function findTool(name: string, pathEnv = process.env.PATH ?? '', exists: (file: string) => boolean = existsSync, platform: NodeJS.Platform = process.platform, pathExt = process.env.PATHEXT, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const win = platform === 'win32';
  const join = win ? path.win32.join : path.posix.join;
  const dirs = [...pathDirs(pathEnv, platform), ...(win ? windowsBins(env) : HOMEBREW_BINS)];
  const endings = win && !/\.\w+$/.test(name) ? (pathExt || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e: string) => e.toLowerCase()) : [''];
  for (const dir of [...new Set(dirs)]) {
    for (const ending of endings) {
      const file = join(dir, `${name}${ending}`);
      if (exists(file)) return file;
    }
  }
  return undefined;
}

/** How to run `name`: by its name when it's on PATH, else its full path in Homebrew's (Windows: installers') folders (else the name, which fails with ENOENT). */
export function toolCommand(name: string, pathEnv = process.env.PATH ?? '', exists: (file: string) => boolean = existsSync, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const found = findTool(name, pathEnv, exists, platform, env.PATHEXT, env);
  if (!found) return name;
  const win = platform === 'win32';
  // Windows writes PATH's folders with a trailing "\\" or in any letter case: the same folder.
  const same = (dir: string): string => (win ? dir.replace(/[\\/]+$/, '').toLowerCase() : dir);
  const dir = same((win ? path.win32 : path.posix).dirname(found));
  return pathDirs(pathEnv, platform).some((d) => same(d) === dir) ? name : found;
}

/** `env` with `dir` at the end of its PATH (however the key is spelled: Windows says "Path"), or undefined when it's there already. */
export function withDirOnPath(env: NodeJS.ProcessEnv, dir: string, platform: NodeJS.Platform = process.platform): Record<string, string> | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const dirs = pathDirs(env[key] ?? '', platform);
  return dirs.includes(dir) ? undefined : { [key]: [...dirs, dir].join(platform === 'win32' ? ';' : ':') };
}
