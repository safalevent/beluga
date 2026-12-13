import { promises as fs } from 'node:fs';
import path from 'node:path';
import { MB, diskShortLine } from '../../shared/transfer-policy.js';

/** Room kept free beyond the file itself: 64 MB plus 1% of it (the journal, the OS, a bit of slack). */
export function diskNeeded(size: number): number {
  return size + 64 * MB + Math.ceil(size * 0.01);
}

/** Free bytes on the disk that holds `dir` (or its nearest folder that exists). */
export async function freeBytes(dir: string): Promise<number> {
  let at = path.resolve(dir);
  for (;;) {
    const st = await fs.statfs(at).catch(() => undefined);
    if (st) return Number(st.bavail) * Number(st.bsize);
    const up = path.dirname(at);
    if (up === at) throw new Error(`No disk found for ${dir}`);
    at = up;
  }
}

export interface DiskCheck {
  readonly ok: boolean;
  readonly needed: number;
  readonly free: number;
  /** Free after the file lands. */
  readonly freeAfter: number;
  /** "needs 72 MB, 40 MB free" when it doesn't fit. */
  readonly message?: string;
}

/** Will a file of `size` bytes fit in `dir`? `already`: bytes of it already on disk (a partial to resume). */
export async function checkDisk(dir: string, size: number, already = 0, free: (dir: string) => Promise<number> = freeBytes): Promise<DiskCheck> {
  const have = await free(dir);
  const needed = diskNeeded(size) - Math.min(already, size);
  const ok = have >= needed;
  return {
    ok,
    needed,
    free: have,
    freeAfter: Math.max(0, have - (size - Math.min(already, size))),
    ...(ok ? {} : { message: diskShortLine(needed, have) }),
  };
}

/** The error a transfer that can't fit ends with. */
export class DiskFullError extends Error {
  constructor(readonly check: DiskCheck) {
    super(`Not enough free space: ${check.message ?? ''}`);
  }
}
