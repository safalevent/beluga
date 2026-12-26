import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { failureWords, toastsFailure } from '../src/ipc/client.js';
import { FILE_GONE, isFileGone } from '../src/shared/file-gone.js';

const missing = path.join(import.meta.dirname, 'no-such-folder', 's.wav');
const errorOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (err: unknown) => err);

describe('a file that is gone', () => {
  it('is told apart from a missing program and other failures', async () => {
    expect(isFileGone(await errorOf(stat(missing)))).toBe(true);
    // Over the socket only the message arrives.
    expect(isFileGone(((await errorOf(readFile(missing))) as Error).message)).toBe(true);
    expect(isFileGone(new Error('spawn gh ENOENT'))).toBe(false);
    expect(isFileGone(new Error("EACCES: permission denied, open '/x/ENOENT: y'"))).toBe(false);
  });

  it('never puts the system error or its path in a toast, and a read-ahead says nothing', async () => {
    expect(failureWords(await errorOf(stat(missing)))).toBe(FILE_GONE);
    expect(failureWords(new Error('disk is full'))).toContain('disk is full');
    expect(toastsFailure('files.readRange')).toBe(false);
    expect(toastsFailure('files.save')).toBe(true);
  });
});
