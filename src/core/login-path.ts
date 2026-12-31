import { spawn } from './proc.js';
import { killTree, ownGroup } from './process-tree.js';
import { refreshWindowsPath } from './windows-path.js';

/**
 * PATH as a new terminal would have it, read while Beluga runs: a program gets PATH once, when it starts,
 * so what you install later isn't on Beluga's. On Windows it's in the registry (windows-path.ts); on macOS and
 * Linux your login shell says it, as the app asks it at the start (src-tauri/src/daemon.rs).
 */

const MARK = '__BELUGA_PATH__';
const SHELL_MS = 5_000;
/** A login shell can take a second to start: the looks every few seconds while you install something share one. */
const FRESH_MS = 20_000;

/** The PATH between the marks (startup files may print other things too). */
export function markedPath(said: string): string | undefined {
  const from = said.indexOf(MARK);
  const to = said.indexOf(MARK, from + MARK.length);
  return from < 0 || to < 0 ? undefined : said.slice(from + MARK.length, to).trim() || undefined;
}

/** `current` with the folders of `said` it lacks, at the end: nothing Beluga already finds changes places. */
export function withNewDirs(current: string, said: string): string {
  return [...new Set([...current.split(':'), ...said.split(':').filter((d) => d.startsWith('/'))].filter(Boolean))].join(':');
}

/** What a shell starts from before its startup files: handed Beluga's own PATH, it would say yours has folders only Beluga added. */
const BARE = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';

/** Your shell's PATH now, as its startup files make it (`login` false: as a terminal window on Linux opens it, which reads fewer of them); undefined when it can't say. */
export function loginPath(shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash'), login = true): Promise<string | undefined> {
  return new Promise((resolve) => {
    // printenv, not "$PATH": fish keeps that as a list and prints it with spaces.
    const child = spawn(shell, [login ? '-ilc' : '-ic', `printf ${MARK}; printenv PATH; printf ${MARK}`], { env: { ...process.env, PATH: BARE }, stdio: ['ignore', 'pipe', 'ignore'], detached: ownGroup(), windowsHide: true });
    let said = '';
    const over = (): void => {
      clearTimeout(timer);
      resolve(markedPath(said));
    };
    const end = (): void => {
      over();
      killTree(child);
    };
    const timer = setTimeout(end, SHELL_MS);
    child.stdout?.setEncoding('utf8').on('data', (text: string) => {
      said += text;
      if (markedPath(said)) end();
    });
    child.on('error', over);
    child.on('close', over);
  });
}

let asked = 0;
let asking: Promise<void> | undefined;

/** Bring Beluga's PATH up to date, for all it starts from now on. `now`: something was just installed, so ask even if it was asked a moment ago. Never throws. */
export async function refreshPath(now = false): Promise<void> {
  if (process.platform === 'win32') return refreshWindowsPath();
  if (asking) await asking;
  if (!now && Date.now() - asked < FRESH_MS) return;
  asking = loginPath()
    .then((said) => {
      if (said) process.env.PATH = withNewDirs(process.env.PATH ?? '', said);
    })
    .finally(() => {
      asked = Date.now();
      asking = undefined;
    });
  await asking;
}
