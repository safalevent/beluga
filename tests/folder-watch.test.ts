import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { watchFolder } from '../src/core/folder-watch.js';
import { waitFor } from './helpers.js';

const stops: Array<() => void> = [];
const dirs: string[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('a watched task folder (B2-107)', () => {
  it('tells once about a burst of edits, and never about Plastic’s or Beluga’s own folders', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-watch-'));
    dirs.push(dir);
    mkdirSync(path.join(dir, '.plastic'));
    mkdirSync(path.join(dir, 'scripts'));
    let told = 0;
    stops.push(watchFolder(dir, () => told++, 30));
    // The version control's own files change as a status is read: that is never an edit.
    writeFileSync(path.join(dir, '.plastic', 'plastic.wktree'), 'x');
    writeFileSync(path.join(dir, 'scripts', 'player.gd'), 'a');
    writeFileSync(path.join(dir, 'scripts', 'player.gd'), 'ab');
    await waitFor(() => told === 1, 4000);
    writeFileSync(path.join(dir, '.plastic', 'plastic.wktree'), 'y');
    writeFileSync(path.join(dir, 'scripts', 'hud.gd'), 'b');
    await waitFor(() => told === 2, 4000);
    expect(told).toBe(2);
  });

  it('never tells about a top folder ignore.conf names (Unity’s Library and Temp) (B22-59)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-watch-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'ignore.conf'), '/Library\r\nTemp/\r\n*.log\r\n');
    mkdirSync(path.join(dir, 'Library'));
    mkdirSync(path.join(dir, 'Temp'));
    let told = 0;
    stops.push(watchFolder(dir, () => told++, 30));
    writeFileSync(path.join(dir, 'Library', 'cache.bin'), 'x');
    writeFileSync(path.join(dir, 'Temp', 'lock'), 'x');
    writeFileSync(path.join(dir, 'Assets.cs'), 'a');
    await waitFor(() => told === 1, 4000);
    writeFileSync(path.join(dir, 'Library', 'cache.bin'), 'y');
    writeFileSync(path.join(dir, 'Temp', 'lock'), 'y');
    // Nothing to wait for when nothing comes: ten quiet spans with only ignored writes.
    await new Promise((r) => setTimeout(r, 300));
    expect(told).toBe(1);
    writeFileSync(path.join(dir, 'Assets2.cs'), 'b');
    await waitFor(() => told === 2, 4000);
    expect(told).toBe(2);
  });

  it('a folder that is gone is left alone', () => {
    expect(() => watchFolder(path.join(os.tmpdir(), 'beluga-watch-none', 'x'), () => undefined)()).not.toThrow();
  });
});
