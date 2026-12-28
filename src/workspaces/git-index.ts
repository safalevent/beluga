import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The files a stopped merge or rebase left with conflicts, read from git's index itself (what
 * `git diff --diff-filter=U` says), relative to the repository's top with `/`. For a yes or no that must
 * be ready at once, with no process started. Nothing for an index it can't read: no file counts then.
 */
export function unmergedFiles(gitDir: string): ReadonlySet<string> {
  const out = new Set<string>();
  try {
    const index = readFileSync(path.join(gitDir, 'index'));
    const version = index.readUInt32BE(4);
    if (index.toString('latin1', 0, 4) !== 'DIRC' || version < 2 || version > 4) return out;
    let at = 12;
    let name = Buffer.alloc(0);
    for (let left = index.readUInt32BE(8); left > 0; left--) {
      const start = at;
      // Times, ids, sizes and a SHA-1 (60 bytes), then the flags: extended, and the stage (0: merged).
      const flags = index.readUInt16BE(at + 60);
      at += flags & 0x4000 ? 64 : 62;
      if (version === 4) {
        // Names share their start with the one before: how much of its end to drop, then the rest.
        let byte = index.readUInt8(at++);
        let drop = byte & 0x7f;
        while (byte & 0x80) {
          byte = index.readUInt8(at++);
          drop = ((drop + 1) << 7) | (byte & 0x7f);
        }
        const end = index.indexOf(0, at);
        name = Buffer.concat([name.subarray(0, name.length - drop), index.subarray(at, end)]);
        at = end + 1;
      } else {
        const end = index.indexOf(0, at);
        name = index.subarray(at, end);
        // Padded with 1 to 8 zeros to a multiple of eight.
        at = start + ((end - start + 8) & ~7);
      }
      if ((flags >> 12) & 3) out.add(name.toString('utf8'));
    }
    return out;
  } catch {
    return new Set();
  }
}
