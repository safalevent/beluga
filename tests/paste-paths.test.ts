import { describe, expect, it } from 'vitest';
import { pastedFrom, pathsInPaste } from '../packages/mac/src/chat/paste-paths-model.js';

describe('a pasted file path', () => {
  const shot = '/Users/kayra/Library/Application Support/CleanShot/media/CleanShot 2026-10-21 at 22.11.43@2x.png';

  it('is found quoted, escaped, plain, as ~/ or a file:// URL', () => {
    expect(pathsInPaste(`"${shot}"`)).toEqual([shot]);
    expect(pathsInPaste(`'${shot}'`)).toEqual([shot]);
    expect(pathsInPaste(shot.replace(/ /g, '\\ '))).toEqual([shot]);
    expect(pathsInPaste(`  ${shot}\n`)).toEqual([shot]);
    expect(pathsInPaste('~/Desktop/a b.png')).toEqual(['~/Desktop/a b.png']);
    expect(pathsInPaste('file:///Users/kayra/My%20Shot.png')).toEqual(['/Users/kayra/My Shot.png']);
  });

  it('leaves anything more than paths alone', () => {
    expect(pathsInPaste(`look at "${shot}"`)).toBeUndefined();
    expect(pathsInPaste(`${shot}\nand this`)).toBeUndefined();
    expect(pathsInPaste('/help')).toBeUndefined();
    expect(pathsInPaste('/compact keep the plan')).toBeUndefined();
    expect(pathsInPaste('https://example.com/a/b.png')).toBeUndefined();
    expect(pathsInPaste('')).toBeUndefined();
    expect(pathsInPaste('relative/path.png')).toBeUndefined();
  });
});

describe('a pasted path in a chat on another computer (BLG-1436)', () => {
  const file = { kind: 'file' };
  const folder = { kind: 'folder' };
  const missing = { kind: 'missing' };

  it('goes from this Mac when every path is a file or folder here', () => {
    expect(pastedFrom([file], [missing])).toBe('here');
    expect(pastedFrom([file, folder], undefined)).toBe('here');
    // Here wins when both have it: it was copied on this Mac.
    expect(pastedFrom([file], [file])).toBe('here');
  });
});
