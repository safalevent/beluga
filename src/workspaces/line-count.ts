import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { limiter } from './limit.js';

/** Bigger files aren't read just for a number: their diff is too big to show, too (git.ts maxBuffer). */
const MAX_BYTES = 32 * 1024 * 1024;
/** A list longer than this keeps its first files' counts: a folder of generated files mustn't hold up the review. */
const MAX_FILES = 2000;
/** Where git looks for a NUL byte to call a file binary. */
const BINARY_PROBE = 8000;
const CHUNK = 64 * 1024;
const NEWLINE = 10;

const reading = limiter(8);

/** The lines a new file adds, as `git diff --numstat` counts them; 0 for a binary file or one that can't be read. */
async function linesIn(file: string): Promise<number> {
  try {
    const info = await lstat(file);
    // Git keeps a link as one line: where it points.
    if (info.isSymbolicLink()) return 1;
    if (!info.isFile() || !info.size || info.size > MAX_BYTES) return 0;
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(CHUNK, info.size));
      let lines = 0;
      let seen = 0;
      let last = NEWLINE;
      while (seen < MAX_BYTES) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, seen);
        if (!bytesRead) break;
        const part = buffer.subarray(0, bytesRead);
        if (seen < BINARY_PROBE && part.subarray(0, BINARY_PROBE - seen).includes(0)) return 0;
        for (let at = part.indexOf(NEWLINE); at !== -1; at = part.indexOf(NEWLINE, at + 1)) lines++;
        last = part[bytesRead - 1]!;
        seen += bytesRead;
      }
      return last === NEWLINE ? lines : lines + 1;
    } finally {
      await handle.close();
    }
  } catch {
    // Deleted since git listed it, or not ours to read: still listed, without a count.
    return 0;
  }
}

/** The lines each of these files in `dir` has, in the same order. */
export function countLines(dir: string, files: readonly string[]): Promise<number[]> {
  return Promise.all(files.map((f, i) => (i < MAX_FILES ? reading(() => linesIn(path.join(dir, f))) : 0)));
}
