import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { loginPath } from '../../core/login-path.js';
import { powershell } from './plan.js';

/**
 * A program's folder on your own PATH for good, so your terminals find it too. Only ever added, at the end,
 * and only when it isn't there: what your PATH has stays as it is.
 */

type Run = (file: string, args: readonly string[], env?: Readonly<Record<string, string>>) => Promise<{ readonly code: number; readonly out: string }>;

/**
 * Windows: your PATH in the registry, read without filling in its %VARIABLES% and written back as the kind it
 * was (setx cuts it at 1024 characters, and .NET's own call writes the variables filled in). The folder comes
 * in a variable, never in the script. Setting any variable the .NET way then tells open programs to look again.
 */
const ADD_TO_USER_PATH = [
  "$ErrorActionPreference = 'Stop'",
  '$dir = $env:BELUGA_ADD_DIR',
  "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
  "$old = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
  "$kind = [Microsoft.Win32.RegistryValueKind]::ExpandString; if ($key.GetValueNames() -contains 'Path') { $kind = $key.GetValueKind('Path') }",
  "$has = $old.Split(';') | Where-Object { [Environment]::ExpandEnvironmentVariables($_).Trim().TrimEnd('\\') -ieq $dir.TrimEnd('\\') }",
  "if (-not $has) { $new = $dir; if ($old.Trim(';')) { $new = $old.TrimEnd(';') + ';' + $dir }; $key.SetValue('Path', $new, $kind); [Environment]::SetEnvironmentVariable('BELUGA_PATH_CHANGED', $null, 'User') }",
  '$key.Close()',
].join('; ');

/** The startup file a new terminal of `shell` reads, and the line for it. */
export function profileLine(shell: string, dir: string, at: { readonly platform: NodeJS.Platform; readonly home: string; readonly env: Readonly<Record<string, string | undefined>>; readonly exists: (file: string) => boolean }): { readonly file: string; readonly line: string } {
  const join = path.posix.join;
  const quoted = `'${dir.replace(/'/g, `'\\''`)}'`;
  const line = `export PATH="$PATH":${quoted}`;
  const name = path.posix.basename(shell);
  if (name === 'fish') return { file: join(at.env.XDG_CONFIG_HOME || join(at.home, '.config'), 'fish', 'conf.d', 'beluga.fish'), line: `set -gx PATH $PATH '${dir.replace(/[\\']/g, '\\$&')}'` };
  if (name === 'zsh') return { file: join(at.env.ZDOTDIR || at.home, at.platform === 'darwin' ? '.zprofile' : '.zshrc'), line };
  if (name === 'bash' && at.platform !== 'darwin') return { file: join(at.home, '.bashrc'), line };
  // A login bash reads the first of these alone: a new .bash_profile would hide the .profile that's there.
  const read = name === 'bash' ? ['.bash_profile', '.bash_login', '.profile'].map((f) => join(at.home, f)) : [];
  return { file: read.find(at.exists) ?? join(at.home, name === 'bash' ? '.bash_profile' : '.profile'), line };
}

/** Whether `dir` is on your own PATH now, putting it there when it isn't. */
export async function keepOnPath(dir: string, at: { readonly platform: NodeJS.Platform; readonly home: string; readonly env: Readonly<Record<string, string | undefined>>; readonly run: Run }): Promise<boolean> {
  if (at.platform === 'win32') return (await at.run(powershell(at.env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ADD_TO_USER_PATH], { BELUGA_ADD_DIR: dir })).code === 0;
  const shell = at.env.SHELL || (at.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  const said = await loginPath(shell, at.platform === 'darwin');
  // It can't say what it has: its startup file is left alone.
  if (!said) return false;
  if (said.split(':').includes(dir)) return true;
  const { file, line } = profileLine(shell, dir, { ...at, exists: existsSync });
  const had = await readFile(file, 'utf8').catch(() => '');
  if (had.includes(line)) return true;
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, `${had && !had.endsWith('\n') ? '\n' : ''}\n# Added by Beluga: the agents you installed\n${line}\n`);
  return true;
}
