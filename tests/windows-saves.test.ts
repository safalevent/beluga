import { describe, expect, it } from 'vitest';
import { samePath } from '../src/workspaces/archive.js';
import { replaceFileSync } from '../src/workspaces/store.js';

/** A rename that fails `times` times with `code`, then works. */
function held(code: string, times: number): { calls: string[]; waits: number[]; move: (a: string, b: string) => void; wait: (ms: number) => void } {
  const calls: string[] = [];
  const waits: number[] = [];
  let left = times;
  const move = (a: string, b: string): void => {
    calls.push(`${a}->${b}`);
    if (left-- > 0) throw Object.assign(new Error(code), { code });
  };
  return { calls, waits, move, wait: (ms) => void waits.push(ms) };
}

describe('saving a file on Windows (an archive’s record, BLG-1239)', () => {
  it('tries again while the file is held a moment, so what was saved stays saved', () => {
    const h = held('EPERM', 2);
    replaceFileSync('tmp', 'workspaces.json', { platform: 'win32', move: h.move, wait: h.wait });
    expect(h.calls).toHaveLength(3);
    expect(h.waits).toHaveLength(2);
  });

  it('gives up once it stays held, and never waits on another error or elsewhere', () => {
    const stuck = held('EBUSY', 99);
    expect(() => replaceFileSync('a', 'b', { platform: 'win32', move: stuck.move, wait: stuck.wait })).toThrow('EBUSY');
    expect(stuck.calls).toHaveLength(7);
    const gone = held('ENOENT', 99);
    expect(() => replaceFileSync('a', 'b', { platform: 'win32', move: gone.move, wait: gone.wait })).toThrow('ENOENT');
    expect(gone.calls).toHaveLength(1);
    const mac = held('EPERM', 99);
    expect(() => replaceFileSync('a', 'b', { platform: 'darwin', move: mac.move, wait: mac.wait })).toThrow('EPERM');
    expect(mac.calls).toHaveLength(1);
  });
});

describe('one folder, however git writes it', () => {
  it('on Windows, either slash and any letter case', () => {
    expect(samePath('C:/Users/kay/wt', 'C:\\Users\\kay\\wt', 'win32')).toBe(true);
    expect(samePath('c:/users/KAY/wt/', 'C:\\Users\\kay\\wt', 'win32')).toBe(true);
    expect(samePath('C:/Users/kay/wt-2', 'C:\\Users\\kay\\wt', 'win32')).toBe(false);
  });

  it('elsewhere, as written', () => {
    expect(samePath('/tmp/wt/', '/tmp/wt', 'darwin')).toBe(true);
    expect(samePath('/tmp/WT', '/tmp/wt', 'darwin')).toBe(false);
  });
});
