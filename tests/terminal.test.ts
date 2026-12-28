import { afterEach, describe, expect, it } from 'vitest';
import { TerminalManager, TerminalSession, childEnv, encodeKey, type TerminalOptions } from '../src/terminal/index.js';
import { lineWidth, type Line } from '../src/ui/text.js';
import { waitFor } from './helpers.js';
import { posixSh } from '../src/terminal/pty.js';

/** sh, or Git Bash on Windows (ConPTY then carries it). */
const SH = posixSh() ?? '/bin/sh';

const open: TerminalSession[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.dispose();
});

function sh(script: string, extra: Partial<TerminalOptions> = {}): TerminalSession {
  const s = new TerminalSession({ id: 't', cwd: process.cwd(), cols: 40, rows: 8, shell: SH, args: ['-c', script], ...extra });
  open.push(s);
  return s;
}

/** An interactive /bin/sh with a fixed prompt. */
function interactive(extra: Partial<TerminalOptions> = {}): TerminalSession {
  return sh('', { args: [], env: { PS1: '$ ', ENV: '' }, ...extra });
}

const text = (line: Line | undefined): string => (line ?? []).map((s) => s.text).join('');
const screen = (s: TerminalSession, back = 0): string[] => s.snapshot(back).lines.map(text);
const waitText = (s: TerminalSession, needle: string, timeout = 5000) =>
  waitFor(() => screen(s).some((l) => l.includes(needle)), timeout);
const waitExit = (s: TerminalSession) => waitFor(() => s.exited, 5000);

describe('TerminalSession output', () => {
  it('shows program output and reports the exit code', async () => {
    const s = sh('printf "hello world"; exit 7');
    const exit = await waitExit(s);
    await waitText(s, 'hello world');
    expect(exit).toEqual({ code: 7 });
    expect(s.running).toBe(false);
    expect(s.snapshot().exited).toEqual({ code: 7 });
    expect(s.snapshot().cursor).toBeUndefined();
  });

  it('keeps wide characters one cell wide in the line model', async () => {
    const s = sh('printf "中文x🙂y"; sleep 2');
    await waitText(s, 'y');
    const line = s.snapshot().lines[0] ?? [];
    expect(text(line)).toBe('中文x🙂y');
    expect(lineWidth(line)).toBe(8);
  });

  it('reports a spawn failure as an exit', async () => {
    const s = sh('true', { shell: '/definitely/not/a/shell' });
    const exit = await waitExit(s);
    expect(exit.code === null || exit.code !== 0).toBe(true);
  });
});

describe('TerminalSession input', () => {
  it('resize() reaches the program', async () => {
    const s = interactive({ cols: 40, rows: 8 });
    s.resize(50, 12);
    expect(s.size).toEqual({ cols: 50, rows: 12 });
    s.run('stty size');
    await waitText(s, '12 50');
    expect(s.snapshot().lines).toHaveLength(12);
  });

  // Windows' ConPTY keeps a program's "bracketed paste on" (ESC[?2004h) to itself, so it never reaches us there.
  it.skipIf(process.platform === 'win32')('paste() brackets the text when the program enables bracketed paste', async () => {
    const s = sh(String.raw`printf '\033[?2004h'; exec cat -v`);
    await waitFor(() => s.applicationCursor === false && s.running);
    await new Promise((r) => setTimeout(r, 200));
    s.paste('hi\n');
    await waitText(s, '^[[200~hi');
  });

  it('kill() ends the program', async () => {
    const s = sh('sleep 30');
    await waitFor(() => s.running);
    s.kill();
    const exit = await waitExit(s);
    expect(exit.code === null || typeof exit.code === 'number').toBe(true);
    expect(s.running).toBe(false);
  });
});

describe('TerminalManager', () => {
  it('opens, reuses, lists and closes sessions', async () => {
    const m = new TerminalManager();
    const opts = { cwd: process.cwd(), cols: 20, rows: 5, shell: '/bin/sh', args: ['-c', 'sleep 30'] };
    const a = m.open('a', opts);
    expect(m.open('a', { ...opts, cols: 30 })).toBe(a);
    expect(a.size.cols).toBe(30);
    const b = m.open('b', opts);
    expect(m.get('b')).toBe(b);
    expect(m.list().map((s) => s.id)).toEqual(['a', 'b']);
    expect(m.close('a')).toBe(true);
    expect(m.close('a')).toBe(false);
    expect(m.get('a')).toBeUndefined();
    m.closeAll();
    expect(m.list()).toEqual([]);
  });
});

describe('encodeKey', () => {
  const cases: [string, string, Parameters<typeof encodeKey>[1], string][] = [
    ['plain text', 'a', {}, 'a'],
    ['enter', '', { return: true }, '\r'],
    ['meta+enter', '', { return: true, meta: true }, '\x1b\r'],
    ['backspace', '', { backspace: true }, '\x7f'],
    ['delete', '', { delete: true }, '\x1b[3~'],
    ['tab', '', { tab: true }, '\t'],
    ['escape', '', { escape: true }, '\x1b'],
    ['up', '', { upArrow: true }, '\x1b[A'],
    ['ctrl+left', '', { leftArrow: true, ctrl: true }, '\x1b[1;5D'],
    ['home', '', { home: true }, '\x1b[H'],
    ['page up', '', { pageUp: true }, '\x1b[5~'],
    ['ctrl+c', 'c', { ctrl: true }, '\x03'],
    ['ctrl+space', ' ', { ctrl: true }, '\x00'],
    ['meta+ctrl+a', 'a', { meta: true, ctrl: true }, '\x1b\x01'],
  ];
  it.each(cases)('%s', (_name, input, key, expected) => {
    expect(encodeKey(input, key)).toBe(expected);
  });

  it('uses SS3 for cursor keys in application cursor mode', () => {
    expect(encodeKey('', { upArrow: true }, { applicationCursor: true })).toBe('\x1bOA');
    expect(encodeKey('', { home: true }, { applicationCursor: true })).toBe('\x1bOH');
    expect(encodeKey('', { upArrow: true, ctrl: true }, { applicationCursor: true })).toBe('\x1b[1;5A');
  });
});

describe('helpers', () => {
  it('childEnv sets TERM/COLORTERM and drops outer-terminal variables', () => {
    const env = childEnv({ FOO: 'bar' }, { PATH: '/bin', COLUMNS: '80', CLAUDECODE: '1', TERM: 'screen', UNDEF: undefined });
    expect(env).toEqual({ PATH: '/bin', TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'beluga', FOO: 'bar' });
  });
});
