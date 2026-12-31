import { existsSync } from 'node:fs';
import path from 'node:path';
import type { OsCommand } from './os-open.js';

/** What Sign In writes and how it starts it: a script the system opens, or a terminal Beluga starts with it. */
export interface SignInScript {
  /** The script's file name (no folder): `.command` on a Mac, `.cmd` on Windows, `.sh` on Linux. */
  readonly name: string;
  readonly content: string;
  /** Linux only: the terminal that runs the script (`{file}` in its args is the script's path). Unset: open the file. */
  readonly terminal?: OsCommand;
}

/** Another subscription, for its provider's own sign-in: the variables that say where, and the names (a start, or whole with `=`) that must not be there. */
export interface SignInPlace {
  readonly env: Readonly<Record<string, string>>;
  readonly without: readonly string[];
}
const NO_PLACE: SignInPlace = { env: {}, without: [] };

const DONE = 'Done? Go back to Beluga and press Check Again.';

/** A word for `sh`: as is when it's safe, else in single quotes. */
export const shQuote = (arg: string): string => (/^[\w./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`);

/** The same for `sh`, a line each: what must not be there out, whatever set it, then its own in. */
export function shPlace({ env, without }: SignInPlace): string[] {
  const names = without.map((start) => (start.endsWith('=') ? start.slice(0, -1) : `${start}[A-Za-z0-9_]*`)).join('|');
  return [...(names ? [`for v in $(env | grep -E '^(${names})=' | cut -d= -f1); do unset "$v"; done`] : []), ...Object.entries(env).map(([name, value]) => `export ${name}=${value ? shQuote(value) : "''"}`)];
}

/**
 * A word for a batch file: as is when it's safe, else in double quotes. `%` is doubled (a batch file
 * reads `%x%` as a variable, even in quotes); a path can't hold `"`, but an argument's is doubled.
 */
export const cmdQuote = (arg: string): string => (/^[\w.:\\/-]+$/.test(arg) ? arg : `"${arg.replace(/%/g, '%%').replace(/"/g, '""')}"`);

/**
 * Terminals a Linux desktop may have, most general first, each with how it runs a program.
 * `x-terminal-emulator` is Debian's and Ubuntu's pick of the user's own.
 */
export const LINUX_TERMINALS: ReadonlyArray<{ readonly cmd: string; readonly args: readonly string[] }> = [
  { cmd: 'x-terminal-emulator', args: ['-e'] },
  { cmd: 'gnome-terminal', args: ['--'] },
  { cmd: 'konsole', args: ['-e'] },
  { cmd: 'xfce4-terminal', args: ['-x'] },
  { cmd: 'kitty', args: [] },
  { cmd: 'alacritty', args: ['-e'] },
  { cmd: 'wezterm', args: ['start', '--'] },
  { cmd: 'foot', args: [] },
  { cmd: 'xterm', args: ['-e'] },
];

/** Whether a program is on PATH (a file of that name in one of its folders). */
export function onPath(name: string, envPath: string | undefined = process.env.PATH): boolean {
  return (envPath ?? '').split(path.delimiter).some((dir) => dir && existsSync(path.join(dir, name)));
}

/** The first terminal this Linux has, or undefined. */
export function findLinuxTerminal(has: (name: string) => boolean = onPath): (typeof LINUX_TERMINALS)[number] | undefined {
  return LINUX_TERMINALS.find((t) => has(t.cmd));
}

/**
 * Install on Windows: a batch file running the maker's own install command (shared/agent-installs.ts) in
 * a console, shown first and kept open so what it said can be read. What cmd reads as its own (|) is
 * only ever inside the command's quotes.
 */
export const installScript = (id: string, command: string): SignInScript => ({
  name: `beluga-install-${id.replace(/[^\w-]/g, '')}.cmd`,
  content: ['@echo off', 'chcp 65001 >nul', 'cls', `echo ${command}`, 'echo.', command, 'echo.', `echo ${DONE}`, 'pause', ''].join('\r\n'),
});

/**
 * The sign-in script for `platform` (BLG-1176, issue #692): it runs the agent's own sign-in in a
 * console window and waits there, so the person reads what it said before going back to Beluga.
 * - macOS: a `.command` file, which Terminal runs when it's opened.
 * - Windows: a `.cmd` batch file, which Explorer runs in a console when it's opened. `call` runs an
 *   agent that is itself a `.cmd` shim (codex.cmd) and comes back; `pause` keeps the window open.
 * - Linux: a `.sh` file run by a terminal that is found (opening it would show it in an editor);
 *   undefined when there is none, so Beluga says what to run instead.
 * `its`: another subscription's (agent/runtime/subscription-home.ts): where it signs in, with
 * nothing of your first one's that the shell may set (agent/runtime/routing-env.ts).
 */
export function signInScript(id: string, command: readonly string[], platform: NodeJS.Platform = process.platform, has: (name: string) => boolean = onPath, its: SignInPlace = NO_PLACE): SignInScript | undefined {
  const base = `beluga-sign-in-${id.replace(/[^\w-]/g, '')}`;
  if (platform === 'win32') {
    const [program, ...args] = command;
    const line = ['call', cmdQuote(program ?? ''), ...args.map(cmdQuote)].join(' ');
    // CRLF: cmd reads a batch file line by line, and some lines go wrong with LF only.
    const sets = [
      ...(its.without.length ? [`for /f "delims==" %%v in ('set ^| findstr /i /b /l "${its.without.join(' ')}"') do set "%%v="`] : []),
      ...Object.entries(its.env).map(([name, value]) => `set "${name}=${value.replace(/%/g, '%%')}"`),
    ];
    const content = ['@echo off', 'chcp 65001 >nul', 'cls', ...sets, line, 'echo.', `echo ${DONE}`, 'pause', ''].join('\r\n');
    return { name: `${base}.cmd`, content };
  }
  const run = [...shPlace(its), command.map(shQuote).join(' ')].join('\n');
  if (platform === 'darwin') return { name: `${base}.command`, content: `#!/bin/sh\nclear\n${run}\necho\necho '${DONE}'\n` };
  const terminal = findLinuxTerminal(has);
  if (!terminal) return undefined;
  return {
    name: `${base}.sh`,
    content: `#!/bin/sh\nclear\n${run}\necho\necho '${DONE}'\nprintf 'Press Enter to close this window. '\nread _\n`,
    terminal: { cmd: terminal.cmd, args: [...terminal.args, '{file}'] },
  };
}
