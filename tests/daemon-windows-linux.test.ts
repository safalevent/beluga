// The daemon on Windows and Linux (BLG-628): what differs there, tested on any computer by handing
// each piece its system (and env) instead of reading this one's.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { commandArgs, shellArgs, takesLoginFlag } from '../src/shared/shells.js';
import { decideTool, insideFolder } from '../src/agent/policy.js';
import { isSendablePath } from '../src/agent/tools.js';
import { codexCommand, findCodex } from '../src/agent/runtime/codex/app-server.js';
import { baseEnv, peerShell } from '../src/core/peer-run.js';
import { CLAUDE_CODE_API } from '../src/ipc/claude-code-api.js';
import { droppedImagePaths, windowsClipboardScript } from '../src/core/attachments.js';
import { expandHome, startsAtHome } from '../src/core/home-path.js';
import { expandPath } from '../src/core/remote-work.js';
import { findTool, toolCommand } from '../src/workspaces/pr.js';

const only = (...files: string[]) => (file: string) => files.includes(file);
const tmp = (): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-win-')));

describe('the terminal on Windows', () => {
  const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const CMD = 'C:\\Windows\\System32\\cmd.exe';
  const BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';

  it('starts PowerShell and cmd without -l, and Git Bash, fish and nu with it', () => {
    for (const shell of [PWSH, POWERSHELL, CMD]) {
      expect(takesLoginFlag(shell)).toBe(false);
      expect(shellArgs({ login: true, extra: ['-NoLogo'], shell })).toEqual(['-NoLogo']);
    }
    for (const shell of [BASH, 'C:\\tools\\fish.exe', 'C:\\tools\\nu.exe']) expect(shellArgs({ login: true, extra: [], shell })).toEqual(['-l']);
  });

  it('keeps every Mac and Linux shell as it was: -l whenever it is a login shell', () => {
    for (const shell of ['/bin/zsh', '/opt/homebrew/bin/fish', '/usr/local/bin/pwsh', '/usr/local/bin/elvish', undefined]) {
      expect(shellArgs({ login: true, extra: [], ...(shell ? { shell } : {}) })).toEqual(['-l']);
      expect(commandArgs(shell, 'npm i')[0]).toBe('-l');
    }
    // An sh-like shell stays to end last (so a quick command's own exit can't hang up its terminal); others run it as is.
    for (const shell of ['/bin/zsh', '/bin/bash', undefined]) expect(commandArgs(shell, 'touch .ready')).toEqual(['-l', '-c', 'touch .ready\nexit $?']);
    for (const shell of ['/opt/homebrew/bin/fish', '/usr/local/bin/pwsh', '/usr/local/bin/elvish']) expect(commandArgs(shell, 'npm i')).toEqual(['-l', '-c', 'npm i']);
    expect(shellArgs({ login: false, extra: ['-i'], shell: '/bin/zsh' })).toEqual(['-i']);
  });

  it('runs one command line the way each Windows shell takes it', () => {
    expect(commandArgs(BASH, 'npm i && npm run dev')).toEqual(['-l', '-c', 'npm i && npm run dev\nexit $?']);
    expect(commandArgs(PWSH, 'npm i')).toEqual(['-NoLogo', '-Command', 'npm i']);
    expect(commandArgs(POWERSHELL, 'npm i')).toEqual(['-NoLogo', '-Command', 'npm i']);
    expect(commandArgs(CMD, 'npm i')).toEqual(['/d', '/s', '/c', 'npm i']);
  });
});

describe('paths from home and full paths, anywhere', () => {
  it('expands ~/ and ~\\ with your home, and only those', () => {
    expect(expandHome('~/a', '/Users/me')).toBe(path.join('/Users/me', 'a'));
    expect(expandHome('~\\Documents\\a.txt', 'C:\\Users\\me')).toBe(path.join('C:\\Users\\me', 'Documents\\a.txt'));
    expect(expandHome('~', 'C:\\Users\\me')).toBe('C:\\Users\\me');
    expect(expandHome('~bob/a', '/Users/me')).toBe('~bob/a');
    expect(expandHome('a/~/b', '/Users/me')).toBe('a/~/b');
    expect(startsAtHome('~\\x')).toBe(true);
    expect(startsAtHome('~x')).toBe(false);
  });

  it('lands on the same file the tools open, so a check and its tool agree', () => {
    for (const p of ['~/proj/x', '~\\proj/x', '~']) expect(expandHome(p, '/Users/me')).toBe(expandPath(p, '/Users/me'));
  });

  it('lets send_file take a Windows path or one from home', () => {
    for (const p of ['/tmp/a.pdf', '~/a.pdf', '~\\a.pdf', 'C:\\Users\\me\\a.pdf', 'D:/out/a.png', '\\\\nas\\share\\a.pdf']) expect(isSendablePath(p), p).toBe(true);
    for (const p of ['a.pdf', 'out\\a.pdf', '~a.pdf']) expect(isSendablePath(p), p).toBe(false);
  });
});

describe("Claude's tools and where they may reach", () => {
  it('compares Windows folders without regard to letter case, and others as they are', () => {
    expect(insideFolder('C:\\Code\\App', 'c:\\code\\app\\vendor', 'win32')).toBe(true);
    expect(insideFolder('C:\\Code\\App', 'C:\\CODE\\APP', 'win32')).toBe(true);
    expect(insideFolder('C:\\Code\\App', 'C:\\Code\\App-old\\x', 'win32')).toBe(false);
    expect(insideFolder('C:\\Code\\App', 'C:\\Code\\Other', 'win32')).toBe(false);
    expect(insideFolder('/code/App', '/code/app/x', 'darwin')).toBe(false);
    expect(insideFolder('/code/app', '/code/app/x', 'linux')).toBe(true);
  });

  it("keeps a friend's file out of the main folder, reached through ~ or a link", () => {
    const dir = tmp();
    const main = path.join(dir, 'app');
    mkdirSync(main);
    symlinkSync(main, path.join(dir, 'shortcut'));
    const ctx = { cwd: main, roots: [main], autoEdit: false, askOnly: true, scope: 'full' as const };
    const fetch = (save_to: string) => decideTool('mcp__beluga__get_peer_file', { peer: 'bob', path: '~/x', save_to }, ctx);
    expect(fetch(path.join(dir, 'shortcut', 'vendor'))).toBe('deny');
    expect(fetch(path.join(main, 'vendor'))).toBe('deny');
    expect(fetch(path.join(dir, 'elsewhere'))).toBe('ask');
    const home = process.env.HOME;
    process.env.HOME = dir;
    try {
      expect(fetch('~/app/vendor')).toBe('deny');
      // Written "~\\app" it's the same folder to the tool that saves it: still denied.
      expect(fetch('~\\app')).toBe('deny');
      expect(fetch('~\\app/vendor')).toBe('deny');
      expect(fetch('~/downloads')).toBe('ask');
    } finally {
      process.env.HOME = home;
    }
  });
});

describe('Codex on Windows', () => {
  const env = { Path: 'C:\\Users\\me\\AppData\\Roaming\\npm;C:\\tools' };

  it('finds codex.exe first, then npm\'s codex.cmd, never the extensionless shim', () => {
    expect(findCodex(env, 'win32', only('C:\\Users\\me\\AppData\\Roaming\\npm\\codex', 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd', 'C:\\tools\\codex.exe'))).toBe('C:\\tools\\codex.exe');
    expect(findCodex(env, 'win32', only('C:\\Users\\me\\AppData\\Roaming\\npm\\codex', 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd'))).toBe('C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd');
    expect(findCodex(env, 'win32', only('C:\\Users\\me\\AppData\\Roaming\\npm\\codex'))).toBeUndefined();
    expect(findCodex({ PATH: '/usr/bin:/opt/bin' }, 'linux', only('/opt/bin/codex'))).toBe('/opt/bin/codex');
  });

  it('starts a .cmd through cmd with everything quoted, and anything else as it is', () => {
    expect(codexCommand('C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd', ['app-server'])).toEqual({ command: '"C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd" "app-server"', args: [], shell: true });
    expect(codexCommand('C:\\a b\\codex.CMD', ['say "hi" & x'])).toEqual({ command: '"C:\\a b\\codex.CMD" "say ""hi"" & x"', args: [], shell: true });
    expect(codexCommand('C:\\tools\\codex.exe', ['app-server'])).toEqual({ command: 'C:\\tools\\codex.exe', args: ['app-server'], shell: false });
    expect(codexCommand('/usr/local/bin/codex', ['app-server']).shell).toBe(false);
  });
});

describe("a friend's command on Windows", () => {
  it('keeps what Windows needs to start programs, whatever the case of PATH, and never tokens', () => {
    const env = { Path: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe', PATHEXT: '.EXE;.CMD', TEMP: 'C:\\Temp', USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData\\Roaming', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', GITHUB_TOKEN: 'sekret', ANTHROPIC_API_KEY: 'sekret' };
    const out = baseEnv(env, 'win32');
    expect(out).toMatchObject({ PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows', ComSpec: env.ComSpec, PATHEXT: '.EXE;.CMD', TEMP: 'C:\\Temp', USERPROFILE: env.USERPROFILE, APPDATA: env.APPDATA, 'ProgramFiles(x86)': env['ProgramFiles(x86)'] });
    expect(Object.values(out)).not.toContain('sekret');
  });

  it('gives a Mac and Linux only the basics, as before', () => {
    expect(baseEnv({ PATH: '/usr/bin', HOME: '/Users/me', SystemRoot: 'x', Path: 'y', GITHUB_TOKEN: 'sekret' }, 'darwin')).toEqual({ PATH: '/usr/bin', HOME: '/Users/me' });
  });

  it('runs it in Git Bash when Windows has it, else cmd', () => {
    expect(peerShell('ls -la', 'win32', () => 'C:\\Program Files\\Git\\bin\\bash.exe')).toEqual({ file: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['-c', 'ls -la'] });
    expect(peerShell('dir', 'win32', () => undefined)).toEqual({ file: 'cmd.exe', args: ['/d', '/s', '/c', 'dir'] });
    expect(peerShell('ls', 'darwin')).toEqual({ file: '/bin/sh', args: ['-c', 'ls'] });
  });
});

describe("the API's full paths", () => {
  const output = CLAUDE_CODE_API['claudeCode.output'].args;
  const ok = (file: string): boolean => output.safeParse(['0123abcd', 'agent-1', file]).success;

  it('takes Windows paths as well as Mac ones, never a relative path or a NUL', () => {
    for (const p of ['/Users/me/shot.png', 'C:\\Users\\me\\shot.png', 'C:/x/shot.png', '\\\\nas\\share\\shot.png']) expect(ok(p), p).toBe(true);
    for (const p of ['shot.png', 'C:shot.png', '..\\x', '/x\0y']) expect(ok(p), p).toBe(false);
  });
});

describe('pasting and dropping pictures on Windows', () => {
  const exists = () => true;

  it('keeps the backslashes of a dropped Windows path', () => {
    expect(droppedImagePaths('C:\\Users\\me\\Pictures\\shot.png', exists, 'win32')).toEqual(['C:\\Users\\me\\Pictures\\shot.png']);
    expect(droppedImagePaths('"C:\\Users\\me\\My Shots\\a.jpg" \\\\nas\\pics\\b.gif', exists, 'win32')).toEqual(['C:\\Users\\me\\My Shots\\a.jpg', '\\\\nas\\pics\\b.gif']);
    expect(droppedImagePaths('~\\Pictures\\a.png', exists, 'win32', 'C:\\Users\\me')).toEqual(['C:\\Users\\me\\Pictures\\a.png']);
  });

  it("saves the clipboard's picture with PowerShell, the path quoted for it", () => {
    const script = windowsClipboardScript("C:\\Users\\o'neil\\.beluga\\attachments\\a.png");
    expect(script).toContain("$img.Save('C:\\Users\\o''neil\\.beluga\\attachments\\a.png', [System.Drawing.Imaging.ImageFormat]::Png)");
    expect(script).toContain('GetFileDropList');
  });
});

describe('tools found on Windows', () => {
  it('finds a program by the endings PATHEXT lists', () => {
    const PATH = 'C:\\Windows\\System32;C:\\Program Files\\GitHub CLI';
    expect(findTool('gh', PATH, only('C:\\Program Files\\GitHub CLI\\gh.exe'), 'win32', '.COM;.EXE;.BAT;.CMD')).toBe('C:\\Program Files\\GitHub CLI\\gh.exe');
    expect(findTool('brew', PATH, only('/opt/homebrew/bin/brew'), 'win32', '.EXE')).toBeUndefined();
    expect(toolCommand('gh', PATH, only('C:\\Program Files\\GitHub CLI\\gh.exe'), 'win32')).toBe('gh');
    // PATH's folder written with a trailing backslash, in another case: still on PATH.
    expect(toolCommand('gh', 'C:\\program files\\github cli\\;C:\\Windows', only('C:\\Program Files\\GitHub CLI\\gh.exe'), 'win32')).toBe('gh');
    expect(findTool('gh', '/usr/bin:/bin', only('/opt/homebrew/bin/gh'), 'darwin')).toBe('/opt/homebrew/bin/gh');
  });

  it('finds gh where Windows installers put it, off a PATH from before the install', () => {
    const PATH = 'C:\\Windows\\System32;C:\\Windows';
    const env = { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ProgramFiles: 'C:\\Program Files' };
    const at = (file: string) => findTool('gh', PATH, only(file), 'win32', '.EXE', env);
    expect(at('C:\\Program Files\\GitHub CLI\\gh.exe')).toBe('C:\\Program Files\\GitHub CLI\\gh.exe');
    expect(at('C:\\Users\\me\\AppData\\Local\\Programs\\GitHub CLI\\gh.exe')).toBe('C:\\Users\\me\\AppData\\Local\\Programs\\GitHub CLI\\gh.exe');
    expect(at('C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\gh.exe')).toBe('C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\gh.exe');
    expect(at('C:\\Users\\me\\scoop\\shims\\gh.exe')).toBe('C:\\Users\\me\\scoop\\shims\\gh.exe');
    expect(at('C:\\ProgramData\\chocolatey\\bin\\gh.exe')).toBe('C:\\ProgramData\\chocolatey\\bin\\gh.exe');
    // Not on PATH: run by its full path, not by a name Windows can't find.
    expect(toolCommand('gh', PATH, only('C:\\Program Files\\GitHub CLI\\gh.exe'), 'win32', env)).toBe('C:\\Program Files\\GitHub CLI\\gh.exe');
    // Homebrew's folders stay a Mac's.
    expect(findTool('gh', PATH, only('/opt/homebrew/bin/gh.exe'), 'win32', '.EXE', env)).toBeUndefined();
  });
});
