import { describe, expect, it } from 'vitest';
import { tildePath } from '../packages/mac/src/lib/brand.js';
import { imageSource, localImage } from '../packages/mac/src/chat/md-images.js';
import { imagePathsIn, pathsInPaste, pickPaths } from '../packages/mac/src/chat/paste-paths-model.js';

/** The desktop app on Windows, where the daemon reports "C:\Users\me\app" (BLG-629). */

describe('Windows paths in the desktop app', () => {
  it('say a path under your home folder from ~, in any letter case', () => {
    const home = 'C:\\Users\\me';
    expect(tildePath(home, 'C:\\Users\\me\\code\\app')).toBe('~\\code\\app');
    expect(tildePath(home, 'c:\\users\\me\\code')).toBe('~\\code');
    expect(tildePath(home, 'C:\\Users\\me')).toBe('~');
    expect(tildePath(home, 'C:\\Users\\meg\\code')).toBe('C:\\Users\\meg\\code');
    expect(tildePath(home, 'D:\\code')).toBe('D:\\code');
    // A Mac's stay exact: a "\" there is part of a name, not a separator.
    expect(tildePath('/Users/k', '/Users/k\\x')).toBe('/Users/k\\x');
    expect(tildePath('/Users/k', '/Users/k/x')).toBe('~/x');
  });

  it("show a picture on this machine by its Windows path or file:/// URL", () => {
    expect(imageSource('C:\\Users\\me\\shot.png')).toEqual({ kind: 'local', path: 'C:\\Users\\me\\shot.png' });
    expect(imageSource('C:/Users/me/shot.png')).toEqual({ kind: 'local', path: 'C:/Users/me/shot.png' });
    expect(imageSource('file:///C:/Users/me/a%20b.png')).toEqual({ kind: 'local', path: 'C:\\Users\\me\\a b.png' });
    expect(imageSource('C:shot.png').kind).toBe('other');
    expect(localImage('C:\\Users\\me\\shot.png', '').file).toBe('shot.png');
  });

  it('take a pasted Windows path, quoted, plain or as a file:/// URL', () => {
    expect(pathsInPaste('"C:\\Users\\me\\Pictures\\My Shot.png"')).toEqual(['C:\\Users\\me\\Pictures\\My Shot.png']);
    expect(pathsInPaste('C:\\Users\\me\\Pictures\\shot.png')).toEqual(['C:\\Users\\me\\Pictures\\shot.png']);
    expect(pathsInPaste('C:\\Users\\me\\Pictures\\My Shot.png')).toEqual(['C:\\Users\\me\\Pictures\\My Shot.png']);
    expect(pathsInPaste('file:///C:/Users/me/My%20Shot.png')).toEqual(['C:\\Users\\me\\My Shot.png']);
    expect(pathsInPaste('\\\\server\\share\\a.png')).toEqual(['\\\\server\\share\\a.png']);
    expect(pathsInPaste('C:relative.png')).toBeUndefined();
  });

  it('find a Windows image path inside a sentence', () => {
    const shot = 'C:\\Users\\me\\Pictures\\Shot 1.png';
    const text = `the button is off here ${shot} can you fix it`;
    expect(pickPaths(imagePathsIn(text), (p) => p === shot)).toEqual([{ start: 23, end: 23 + shot.length, path: shot }]);
  });
});
