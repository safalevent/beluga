import { describe, expect, it } from 'vitest';
import { findAcpCommand } from '../src/agent/runtime/acp/connection.js';
import { installCommandOf } from '../src/agent/runtime/acp/entry.js';
import { findCodex } from '../src/agent/runtime/codex/app-server.js';
import { pathWith, registryPathDirs } from '../src/core/windows-path.js';
import { installCommand } from '../src/shared/agent-installs.js';

const home = 'C:\\Users\\k';
const env = { Path: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\k\\AppData\\Local', APPDATA: 'C:\\Users\\k\\AppData\\Roaming' };
const only = (file: string) => (f: string): boolean => f === file;

describe('agents on a Windows PC', () => {
  it('are found where their installers put them, before Beluga’s PATH knows', () => {
    const codex = 'C:\\Users\\k\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe';
    expect(findCodex(env, 'win32', only(codex), home)).toBe(codex);
    const agy = 'C:\\Users\\k\\AppData\\Local\\agy\\bin\\agy.exe';
    expect(findAcpCommand({ command: 'agy' }, env, 'win32', only(agy), home)).toBe(agy);
    // npm makes only a .cmd (npx is one itself).
    const gemini = 'C:\\Users\\k\\AppData\\Roaming\\npm\\gemini.cmd';
    expect(findAcpCommand({ command: 'gemini' }, env, 'win32', only(gemini), home)).toBe(gemini);
  });

  it('offer their Windows command to copy', () => {
    const command = installCommand('antigravity', 'windows');
    expect(installCommandOf({ install: `Install the Antigravity CLI: ${command}` })).toBe(command);
  });
});

describe('Windows’ PATH, read again while Beluga runs', () => {
  it('adds only what is new, with its variables filled in, and leaves out what it can’t read', () => {
    const said = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;c:\\windows\\;%NOPE%\\x;C:\\Users\\U\uFFFDur\\bin;D:\\Git\\cmd\r\n\r\n';
    const dirs = registryPathDirs(said, { UserProfile: home });
    expect(pathWith('C:\\Windows;C:\\Tools', dirs)).toBe('C:\\Windows;C:\\Tools;C:\\Users\\k\\bin;D:\\Git\\cmd');
    expect(registryPathDirs('ERROR: The system was unable to find the specified registry key or value.', {})).toEqual([]);
  });
});
