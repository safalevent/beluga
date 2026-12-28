import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readLocalImage } from '../src/core/local-image.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'local-image-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('a picture a chat names by its path, in one trip (BLG-1515)', () => {
  it('refuses what is not a picture, a relative path, and a missing file', async () => {
    const notes = path.join(dir, 'notes.txt');
    writeFileSync(notes, 'hi');
    await expect(readLocalImage(notes)).rejects.toThrow('Not an image');
    await expect(readLocalImage('shot.png')).rejects.toThrow('whole path');
    await expect(readLocalImage(path.join(dir, 'gone.png'))).rejects.toThrow(/ENOENT/);
  });
});
