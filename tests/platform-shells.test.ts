import { describe, expect, it, vi } from 'vitest';
import { killTree, ownGroup } from '../src/core/process-tree.js';
import { defaultShell } from '../src/terminal/pty.js';
import { windowsTerminalShell } from '../src/terminal/windows-terminal.js';

const only = (...files: string[]) => (file: string) => files.includes(file);

describe('shells on Windows and Linux', () => {

  it('opens Windows Terminal’s default profile on Windows, when it’s a program there (BLG-1443)', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ProgramFiles: 'C:\\Program Files', SystemRoot: 'C:\\Windows', Path: 'C:\\Windows\\System32;C:\\Tools' };
    const settings = (body: string) => (file: string) => {
      if (file.includes('Microsoft.WindowsTerminal_8wekyb3d8bbwe')) return body;
      throw new Error('ENOENT');
    };
    const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
    // A real settings.json: comments, trailing commas, PowerShell 7 as a dynamic profile with no commandline.
    const file = `{
      // Windows Terminal
      "defaultProfile": "{574e775e-4f2a-5b96-ac1e-a2962a402336}",
      "profiles": { "list": [
        { "guid": "{61c54bbd-c2c6-5271-96e7-009a87ff44bf}", "name": "Windows PowerShell", "commandline": "%SystemRoot%\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" },
        { "guid": "{574e775e-4f2a-5b96-ac1e-a2962a402336}", "name": "PowerShell", "source": "Windows.Terminal.PowershellCore", },
        { "guid": "{2c4de342-38b7-51cf-b940-2309a097f518}", "name": "Ubuntu", "source": "Windows.Terminal.Wsl" },
      ] },
    }`;
    expect(windowsTerminalShell(env, only(pwsh), settings(file))).toBe(pwsh);
    // cmd picked in Windows Terminal: its built-in profile, which has no commandline.
    const cmd = `{ "defaultProfile": "{0caa0dad-35be-5f56-a8ff-afceeeaa6101}", "profiles": { "list": [] } }`;
    expect(windowsTerminalShell({ ...env, ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, only(), settings(cmd))).toBe('C:\\Windows\\System32\\cmd.exe');
    // A commandline is expanded and found; one on PATH is found there.
    const ps = file.replace(/"defaultProfile": "[^"]+"/, '"defaultProfile": "Windows PowerShell"');
    expect(windowsTerminalShell(env, only('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), settings(ps))).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    const nu = `{ "defaultProfile": "{n}", "profiles": [{ "guid": "{n}", "commandline": "nu.exe" }] }`;
    expect(windowsTerminalShell(env, only('C:\\Tools\\nu.exe'), settings(nu))).toBe('C:\\Tools\\nu.exe');
    // WSL is no program here: the usual PowerShell order picks.
    const wsl = file.replace(/"defaultProfile": "[^"]+"/, '"defaultProfile": "{2c4de342-38b7-51cf-b940-2309a097f518}"');
    expect(windowsTerminalShell(env, only(pwsh), settings(wsl))).toBeUndefined();
    expect(defaultShell(env, 'win32', only(pwsh), { windowsTerminal: () => undefined })).toBe(pwsh);
    expect(defaultShell(env, 'win32', only(pwsh), { windowsTerminal: () => 'C:\\Tools\\nu.exe' })).toBe('C:\\Tools\\nu.exe');
    // No Windows Terminal at all.
    expect(windowsTerminalShell(env, only(pwsh), () => { throw new Error('ENOENT'); })).toBeUndefined();
  });

  it('takes your account’s login shell when the daemon has no $SHELL (BLG-1443)', () => {
    expect(defaultShell({}, 'linux', only('/usr/bin/fish', '/bin/bash'), { account: () => '/usr/bin/fish' })).toBe('/usr/bin/fish');
    expect(defaultShell({ SHELL: '/bin/bash' }, 'linux', only('/usr/bin/fish', '/bin/bash'), { account: () => '/usr/bin/fish' })).toBe('/bin/bash');
  });
});

describe('stopping a command with everything it started', () => {
  it('signals the process group where there are groups', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    killTree({ pid: 4242, kill: () => true }, 'linux');
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
    kill.mockRestore();
    expect(ownGroup('darwin')).toBe(true);
    expect(ownGroup('win32')).toBe(false);
  });
});
