import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileCopies, type Call } from '../src/machines/copies.js';
import { PREVIEW_PX, type Preview, previewHere } from '../src/machines/previews.js';
import { readPieceHere, type DownPiece } from '../src/machines/uploads.js';
import { readLocalImage } from '../src/core/local-image.js';
import { isSecretPath } from '../src/core/shares.js';

/**
 * A picture a chat on another computer shows (BLG-1424): the chat draws it from a small preview that
 * computer makes, so the whole file does not move; the whole file moves only when it's opened. The
 * preview is kept here: an unchanged picture is never sent again, and it shows offline.
 */

const made: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-previews-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The computer there: answers previews and pieces from its own disk, counting the bytes it sends. */
function computer(): { call: Call; sent: () => number; offline: (v: boolean) => void } {
  let bytes = 0;
  let down = false;
  const call: Call = async (method, args) => {
    if (down) throw new Error('Studio PC isn’t connected right now');
    if (method === 'machines.download.thumb') {
      const got: Preview = await previewHere(args[0] as string, args[1] as number, args[2] as never);
      if (!got.same) bytes += Buffer.from(got.b64, 'base64').length;
      return got;
    }
    expect(method).toBe('machines.download.piece');
    const piece: DownPiece = await readPieceHere(args[0] as string, args[1] as number);
    bytes += Buffer.from(piece.b64, 'base64').length;
    return piece;
  };
  return { call, sent: () => bytes, offline: (v) => void (down = v) };
}

describe('pictures from another computer (BLG-1424)', () => {

  it('never makes a preview of a secret or of a file that is not a picture', async () => {
    const there = temp();
    const notes = path.join(there, 'notes.txt');
    writeFileSync(notes, 'hello');
    await expect(previewHere(notes, PREVIEW_PX)).rejects.toThrow(/picture/);
    await expect(previewHere(path.join(there, '.env'), PREVIEW_PX)).rejects.toThrow(/private|picture/);
  });

  it('shows a picture kept as proof, and nothing else of Beluga’s own folder', async () => {
    const home = temp();
    vi.stubEnv('BELUGA_HOME', home);
    const kept = path.join(home, 'proof', 'BLG-1');
    mkdirSync(kept, { recursive: true });
    const shot = path.join(kept, 'p_1-login.png');
    writeFileSync(shot, PNG.sync.write(new PNG({ width: 4, height: 4 })));
    const pc = computer();
    const copies = new FileCopies({ dir: path.join(home, 'cache', 'computer-copies') });
    const preview = await copies.preview('pc', 'Studio PC', shot, PREVIEW_PX, pc.call);
    const whole = await copies.fetch('pc', 'Studio PC', shot, pc.call);
    for (const file of [shot, preview.path, whole.path]) expect((await readLocalImage(file)).same).toBeFalsy();
    // Still private to everyone who isn't you: shares, a factory's members, what is sent.
    expect(isSecretPath(shot)).toBe(true);

    writeFileSync(path.join(home, 'identity.json'), '{}');
    writeFileSync(path.join(home, 'beside.png'), 'x');
    writeFileSync(path.join(kept, 'notes.md'), 'x');
    symlinkSync(path.join(home, 'identity.json'), path.join(kept, 'link.png'));
    symlinkSync(path.join(kept, 'notes.md'), path.join(kept, 'notes.png'));
    for (const file of [path.join(home, 'beside.png'), path.join(kept, 'link.png'), path.join(kept, 'notes.png')]) {
      await expect(previewHere(file, PREVIEW_PX)).rejects.toThrow('private');
      await expect(readPieceHere(file, 0)).rejects.toThrow('private');
      await expect(readLocalImage(file)).rejects.toThrow('private');
    }
    await expect(readPieceHere(path.join(kept, 'notes.md'), 0)).rejects.toThrow('private');
  });
});
