import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { reattach, registerAttachment } from '../src/core/attachments.js';

describe('a sent image back in the box', () => {
  it('keeps its number while the session knows the file, else gets a new one', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'reattach-'));
    const file = path.join(dir, 'shot.png');
    writeFileSync(file, 'png');
    const a = registerAttachment(file, 3);
    expect(reattach('shot.png', dir)?.n).toBe(a.n);
    writeFileSync(path.join(dir, 'older.png'), 'png');
    expect(reattach('older.png', dir)).toMatchObject({ path: path.join(dir, 'older.png'), size: 3 });
    expect(reattach('missing.png', dir)).toBeUndefined();
    expect(reattach('../secret.png', dir)).toBeUndefined();
  });
});
