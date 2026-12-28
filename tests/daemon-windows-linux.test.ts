// The daemon on Windows and Linux (BLG-628): what differs there, tested on any computer by handing
// each piece its system (and env) instead of reading this one's.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { commandArgs } from '../src/shared/shells.js';
import { decideTool, insideFolder } from '../src/agent/policy.js';
import { isSendablePath } from '../src/agent/tools.js';
import { codexCommand } from '../src/agent/runtime/codex/app-server.js';
import { baseEnv } from '../src/core/peer-run.js';
import { CLAUDE_CODE_API } from '../src/ipc/claude-code-api.js';
import { expandHome, startsAtHome } from '../src/core/home-path.js';
import { expandPath } from '../src/core/remote-work.js';
const tmp = (): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-win-')));

describe('the terminal on Windows', () => {
  const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const CMD = 'C:\\Windows\\System32\\cmd.exe';
  const BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';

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
});

describe("the API's full paths", () => {
  const output = CLAUDE_CODE_API['claudeCode.output'].args;
  const ok = (file: string): boolean => output.safeParse(['0123abcd', 'agent-1', file]).success;

  it('takes Windows paths as well as Mac ones, never a relative path or a NUL', () => {
    for (const p of ['/Users/me/shot.png', 'C:\\Users\\me\\shot.png', 'C:/x/shot.png', '\\\\nas\\share\\shot.png']) expect(ok(p), p).toBe(true);
    for (const p of ['shot.png', 'C:shot.png', '..\\x', '/x\0y']) expect(ok(p), p).toBe(false);
  });
});
