import { describe, expect, it } from 'vitest';
import { cmdQuote, signInScript } from '../src/core/sign-in-script.js';

describe('the sign-in script for each system (#692)', () => {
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
