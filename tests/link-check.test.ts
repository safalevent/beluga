import { afterEach, describe, expect, it } from 'vitest';
import { openLabelOf, showsInFolder, surfaceCheck } from '../packages/mac/src/lib/link-check.js';
import { closeSheet, currentSheet } from '../packages/mac/src/lib/sheets.js';

/** A program clicked in the chat asks first (Surface check), unless that's off; anything else opens on the click (B2-63). */
describe('the surface check', () => {
  afterEach(closeSheet);

  const check = (opened: string[]) => ({ what: 'path' as const, target: 'C:\\Tools\\setup.exe', openLabel: 'Open', open: () => void opened.push('open') });

  it('asks before opening while it is on, and opens only when told to', () => {
    const opened: string[] = [];
    surfaceCheck(check(opened), true);
    const sheet = currentSheet();
    expect(sheet?.kind).toBe('surface_check');
    expect(opened).toEqual([]);
    if (sheet?.kind === 'surface_check') sheet.open();
    expect(opened).toEqual(['open']);
  });

  it('opens at once when it is off', () => {
    const opened: string[] = [];
    surfaceCheck(check(opened), false);
    expect(currentSheet()).toBeUndefined();
    expect(opened).toEqual(['open']);
  });

  it('shows a program in its folder instead of running it', () => {
    for (const p of ['C:\\Tools\\setup.exe', 'C:\\x\\a.MSI', 'C:\\x\\Tool.lnk', '/Applications/X.app', '/home/me/Tool.AppImage']) expect(showsInFolder(p, false)).toBe(true);
    for (const p of ['C:\\x\\notes.txt', 'src/app.ts', 'scripts/build.py', '/x/shot.png']) expect(showsInFolder(p, false)).toBe(false);
    // A folder is a folder, whatever its name ends with.
    expect(showsInFolder('/Applications/X.app', true)).toBe(false);
  });

  it('names its main button for what a click does', () => {
    expect(openLabelOf('C:\\x\\notes.txt', false, 'windows')).toBe('Open');
    expect(openLabelOf('C:\\x', true, 'windows')).toBe('Open Folder');
    expect(openLabelOf('C:\\Tools\\setup.exe', false, 'windows')).toMatch(/^Show in /);
  });
});
