import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type FileLinks, Pull } from '../../src/core/chat/file-transfer.js';
import type { FileFrame } from '../../src/net/mesh/mesh.js';

/**
 * A friend with two computers (BLG-1482): only the one they shared the file from has it.
 * The other one's "not here" must not make the pull wait for the friend to "come online".
 */
describe('pulling a chat file from someone with two computers', () => {
  it('asks their other computer when the first one doesn’t have it', async () => {
    const data = Buffer.from('a picture, shared from the laptop');
    const sha = createHash('sha256').update(data).digest('hex');
    const asked: string[] = [];
    let pull: Pull | undefined;
    const links: FileLinks = {
      computers: () => ['desktop', 'laptop'],
      send: (peerId, frame, address) => {
        if (frame.t !== 'f_get') return true;
        asked.push(address ?? '');
        // Answer like the mesh would, from that computer.
        queueMicrotask(() => {
          const answer: FileFrame =
            address === 'laptop'
              ? { t: 'f_data', rid: frame.rid, off: frame.off, d: data.subarray(frame.off, frame.off + frame.len).toString('base64') }
              : { t: 'f_err', rid: frame.rid, off: frame.off, e: 'not here' };
          if (answer.t === 'f_data') pull!.onData(peerId, answer, address);
          else pull!.onError(peerId, answer as Extract<FileFrame, { t: 'f_err' }>, address);
        });
        return true;
      },
    };
    const waiting: boolean[] = [];
    const part = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-pull-')), 'file.part');
    pull = new Pull(links, { sha, size: data.length, sources: ['bran'] }, part, { progress: () => undefined, waiting: (w) => waiting.push(w) });
    void pull.start();

    expect(await pull.done).toBeUndefined();
    expect(asked).toEqual(['desktop', 'laptop']);
    expect(waiting).not.toContain(true);
    expect(readFileSync(part)).toEqual(data);
  });
});
