import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { attachmentLabel, chipText, expandChips, formatBytes, isOwnImageFile, linkedImages, mediaTypeOf, registerAttachment, withImagePaths } from '../src/core/attachments.js';

describe('image chips', () => {
  it('turns chips into image links on send, leaving unknown ones', () => {
    const a = registerAttachment('/x/attachments/20260101-1.png', 120 * 1024);
    expect(attachmentLabel(a)).toBe(`📎 image ${a.n} (png, 120K)`);
    const out = expandChips(`what is this? ${chipText(a.n)} and [image 999]`, 'me');
    expect(out.text).toBe(`what is this? [📎 image ${a.n} (png, 120K)](beluga-attachment:me/20260101-1.png) and [image 999]`);
    expect(out.attachments).toEqual([a]);
    expect(formatBytes(500)).toBe('500B');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0M');
  });
});

describe('images for Claude', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-att-'));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  writeFileSync(path.join(dir, 'a.png'), png);
  mkdirSync(path.join(dir, 'room'));
  writeFileSync(path.join(dir, 'room', 'b.jpg'), png);

  it('finds only linked images that are in the attachments folder', () => {
    const prompt = '[x](klaud-attachment:me/a.png) [y](klaud-attachment:me/b.jpg) [z](klaud-attachment:me/missing.png) [w](klaud-attachment:me/notes.txt)';
    expect(linkedImages(prompt, dir)).toEqual([path.join(dir, 'a.png'), path.join(dir, 'room', 'b.jpg')]);
    expect(linkedImages('klaud-attachment:me/../secret.png', dir)).toEqual([]);
    expect(mediaTypeOf('a.JPG')).toBe('image/jpeg');
  });

  it('points linked images at their files for an answer Claude reads as text', () => {
    const answer = 'like this [📎 image 1 (png, 1K)](klaud-attachment:me/a.png), not [x](klaud-attachment:me/missing.png)';
    expect(withImagePaths(answer, dir)).toBe(`like this [📎 image 1 (png, 1K)](${path.join(dir, 'a.png')}), not [x](klaud-attachment:me/missing.png)`);
    // Only an image right in the folder (the one your own run may Read): a room copy stays a link.
    expect(withImagePaths('[y](klaud-attachment:me/b.jpg)', dir)).toBe('[y](klaud-attachment:me/b.jpg)');
    expect(withImagePaths('klaud-attachment:me/../secret.png', dir)).toBe('klaud-attachment:me/../secret.png');
    expect(withImagePaths('klaud-attachment:me/a\\..\\x.png', dir)).toBe('klaud-attachment:me/a\\..\\x.png');
  });

  it('knows an image right in the folder, where it really is', () => {
    expect(isOwnImageFile(path.join(dir, 'a.png'), dir)).toBe(true);
    expect(isOwnImageFile(path.join(dir, 'room', 'b.jpg'), dir)).toBe(false);
    expect(isOwnImageFile(path.join(dir, 'missing.png'), dir)).toBe(false);
    expect(isOwnImageFile(dir, dir)).toBe(false);
  });
});

describe('an image linked into an answer', () => {
  it("stays in Beluga's own folder: secret, and never sent (only your own run's Read of it is let through, policy.ts)", async () => {
    const { attachmentsDir } = await import('../src/core/attachments.js');
    const { isSecretPath } = await import('../src/core/shares.js');
    expect(isSecretPath(path.join(attachmentsDir(), 'shot.png'))).toBe(true);
    expect(isSecretPath(path.join(attachmentsDir(), 'received', 'f-shot.png'))).toBe(true);
  });
});
