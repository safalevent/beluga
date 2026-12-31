import path from 'node:path';
import { execFile } from './proc.js';

/**
 * Windows hands a program the PATH as it is when the program starts, so what you install while Beluga
 * runs (an agent's CLI, Node, Git) isn't on Beluga's. The installers write it to the registry: read
 * there, the folders that are new go at the end of Beluga's own.
 */

const KEYS = ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'] as const;

/** The folders in `reg query … /v Path`'s answer, with their %VARIABLES% filled in. One it can't read whole (another code page's letters, a variable not set) is left out. */
export function registryPathDirs(said: string, env: NodeJS.ProcessEnv): string[] {
  const value = /\bREG_(?:EXPAND_)?SZ\s+(.+)/.exec(said)?.[1]?.trim() ?? '';
  const vars = new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  return value
    .split(';')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1').replace(/%([^%]+)%/g, (whole, name: string) => vars.get(name.toUpperCase()) ?? whole))
    .filter((dir) => path.win32.isAbsolute(dir) && !/[%\uFFFD]/.test(dir));
}

/** `current` with the folders it lacks at the end (Windows reads them in any letter case, with or without a last "\"). */
export function pathWith(current: string, dirs: readonly string[]): string {
  const same = (dir: string): string => dir.replace(/[\\/]+$/, '').toLowerCase();
  const have = current.split(';').filter(Boolean);
  const seen = new Set(have.map(same));
  const fresh = dirs.filter((dir) => !seen.has(same(dir)) && seen.add(same(dir)));
  return fresh.length ? [...have, ...fresh].join(';') : current;
}

const read = (key: string): Promise<string> =>
  new Promise((resolve) => {
    const reg = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    // Not there, or not readable: Beluga goes on with the PATH it has.
    execFile(reg, ['query', key, '/v', 'Path'], { windowsHide: true, timeout: 5_000 }, (_err, stdout) => resolve(String(stdout ?? '')));
  });

/** Bring Beluga's PATH up to date with Windows' (nothing elsewhere). Never throws. */
export async function refreshWindowsPath(): Promise<void> {
  if (process.platform !== 'win32') return;
  const said = await Promise.all(KEYS.map(read));
  process.env.PATH = pathWith(process.env.PATH ?? '', said.flatMap((s) => registryPathDirs(s, process.env)));
}
