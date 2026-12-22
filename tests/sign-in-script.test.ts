import { describe, expect, it } from 'vitest';
import { cmdQuote, signInScript } from '../src/core/sign-in-script.js';

describe('the sign-in script for each system (#692)', () => {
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

  it('an id never escapes the temp folder', () => {
    expect(signInScript('../x y', ['a'], 'win32')!.name).toBe('beluga-sign-in-xy.cmd');
  });
});
