import { describe, expect, it } from 'vitest';
import { cmdQuote, findLinuxTerminal, signInScript } from '../src/core/sign-in-script.js';

describe('the sign-in script for each system (#692)', () => {
  it('a Mac gets a .command Terminal runs', () => {
    const s = signInScript('claude', ['/Users/me/claude', 'auth', 'login'], 'darwin');
    expect(s).toMatchObject({ name: 'beluga-sign-in-claude.command' });
    expect(s!.content.startsWith('#!/bin/sh\n')).toBe(true);
    expect(s!.content).toContain('/Users/me/claude auth login\n');
    expect(s!.terminal).toBeUndefined();
  });

  it('Windows gets a .cmd batch file: call for .cmd shims, CRLF, a pause at the end', () => {
    const s = signInScript('opencode', ['C:\\Program Files\\nodejs\\opencode.cmd', 'auth', 'login'], 'win32')!;
    expect(s.name).toBe('beluga-sign-in-opencode.cmd');
    expect(s.terminal).toBeUndefined();
    expect(s.content).toContain('call "C:\\Program Files\\nodejs\\opencode.cmd" auth login\r\n');
    expect(s.content.split('\r\n')).toEqual(expect.arrayContaining(['@echo off', 'pause']));
    expect(s.content.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('a batch word is quoted when it must be, with % doubled', () => {
    expect(cmdQuote('C:\\x\\kimi.exe')).toBe('C:\\x\\kimi.exe');
    expect(cmdQuote('a b')).toBe('"a b"');
    expect(cmdQuote('50%')).toBe('"50%%"');
    expect(cmdQuote('a&b')).toBe('"a&b"');
    expect(cmdQuote('say "hi"')).toBe('"say ""hi"""');
  });

  it('Linux gets a .sh run by the first terminal found, and waits for Enter', () => {
    const s = signInScript('kimi', ['kimi'], 'linux', (n) => n === 'gnome-terminal' || n === 'xterm')!;
    expect(s.name).toBe('beluga-sign-in-kimi.sh');
    expect(s.terminal).toEqual({ cmd: 'gnome-terminal', args: ['--', '{file}'] });
    expect(s.content).toContain('read _');
    expect(signInScript('kimi', ['kimi'], 'linux', () => false)).toBeUndefined();
    expect(findLinuxTerminal(() => false)).toBeUndefined();
  });

  it('an id never escapes the temp folder', () => {
    expect(signInScript('../x y', ['a'], 'win32')!.name).toBe('beluga-sign-in-xy.cmd');
  });
});
