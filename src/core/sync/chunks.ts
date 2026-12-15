import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { CHUNK_BYTES, type FsChunkRef } from '../../protocol.js';
import { idOf } from './hashes.js';

/**
 * Content-defined chunks (BLG-1373, FastCDC's gear hash): a file is cut where its bytes say, not every
 * N bytes, so text put in near the start moves the cuts with it and the chunks after still match. Both
 * Macs cut the same way, so a big file edited in one place sends only the chunks around the edit.
 */
export const MIN_CHUNK = 16 * 1024;
export const AVG_CHUNK = 64 * 1024;
export const MAX_CHUNK = CHUNK_BYTES;

/** Files smaller than this go whole: a delta would save little and cost a round trip. */
export const DELTA_MIN_BYTES = 256 * 1024;

/** The gear table: 256 fixed pseudo-random words (the same on every Mac: xorshift32 from a fixed seed). */
const GEAR = (() => {
  const t = new Uint32Array(256);
  let x = 0x9e3779b9;
  for (let i = 0; i < 256; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    t[i] = x;
  }
  return t;
})();

// Harder to cut before the average size, easier after (FastCDC's normalized chunking). High bits: they
// depend on the last 32 bytes, low ones only on the last few.
const MASK_HARD = 0xffffc000; // 18 bits
const MASK_EASY = 0xfffc0000; // 14 bits

/** Where the chunk starting at `start` ends, looking at most up to `end`: → its length. */
export function cutPoint(buf: Uint8Array, start: number, end: number): number {
  const n = end - start;
  if (n <= MIN_CHUNK) return n;
  const normal = Math.min(AVG_CHUNK, n);
  let h = 0;
  let i = MIN_CHUNK;
  for (; i < normal; i++) {
    h = ((h << 1) + GEAR[buf[start + i]!]!) >>> 0;
    if ((h & MASK_HARD) === 0) return i + 1;
  }
  for (; i < n; i++) {
    h = ((h << 1) + GEAR[buf[start + i]!]!) >>> 0;
    if ((h & MASK_EASY) === 0) return i + 1;
  }
  return n;
}

/** A file cut into chunks: its size, its content id, and each chunk's place and id. */
export interface Chunked {
  readonly size: number;
  readonly hash: string;
  readonly chunks: readonly FsChunkRef[];
}

const READ_BYTES = 4 * 1024 * 1024;

/** Cut a file on this Mac into chunks (read as it goes: any size). */
export async function chunkFile(abs: string): Promise<Chunked> {
  const handle = await fs.open(abs, 'r');
  try {
    const whole = createHash('sha256');
    const chunks: FsChunkRef[] = [];
    const buf = Buffer.alloc(READ_BYTES + MAX_CHUNK);
    let len = 0;
    let at = 0; // the file offset of buf[0]
    let eof = false;
    while (!eof || len > 0) {
      while (!eof && len < buf.length) {
        const { bytesRead } = await handle.read(buf, len, buf.length - len, at + len);
        if (bytesRead === 0) eof = true;
        len += bytesRead;
      }
      let start = 0;
      // Cut only where a whole MAX_CHUNK is in view (or the file ended), so the cuts don't depend on reads.
      while (len - start >= MAX_CHUNK || (eof && start < len)) {
        const l = cutPoint(buf, start, Math.min(len, start + MAX_CHUNK));
        const piece = buf.subarray(start, start + l);
        whole.update(piece);
        chunks.push({ o: at + start, l, h: idOf(createHash('sha256').update(piece)) });
        start += l;
      }
      buf.copyWithin(0, start, len);
      at += start;
      len -= start;
      if (eof && len === 0) break;
    }
    return { size: at, hash: idOf(whole), chunks };
  } finally {
    await handle.close();
  }
}

/** One part of a file being made: bytes the other copy already has (`reuse`), or bytes to send. */
export type Segment =
  | { readonly kind: 'reuse'; readonly from: number; readonly at: number; readonly length: number }
  | { readonly kind: 'send'; readonly at: number; readonly length: number };

/**
 * How to make the file `target` lists out of the one `source` lists: each chunk the source has is reused
 * (wherever it is in it), the rest is sent. Neighbours are joined: reused runs that are next to each other
 * in both files, and sent runs up to one piece (`CHUNK_BYTES`).
 */
export function segments(target: readonly FsChunkRef[], source: readonly FsChunkRef[]): Segment[] {
  const where = new Map<string, number>();
  for (const c of source) if (!where.has(c.h)) where.set(c.h, c.o);
  const out: Segment[] = [];
  for (const c of target) {
    const from = where.get(c.h);
    const last = out[out.length - 1];
    if (from !== undefined) {
      if (last?.kind === 'reuse' && last.at + last.length === c.o && last.from + last.length === from) out[out.length - 1] = { ...last, length: last.length + c.l };
      else out.push({ kind: 'reuse', from, at: c.o, length: c.l });
    } else if (last?.kind === 'send' && last.at + last.length === c.o && last.length + c.l <= CHUNK_BYTES) {
      out[out.length - 1] = { ...last, length: last.length + c.l };
    } else {
      out.push({ kind: 'send', at: c.o, length: c.l });
    }
  }
  return out;
}

/** Bytes a plan sends (the rest is reused). */
export const sentBytes = (plan: readonly Segment[]): number => plan.reduce((n, s) => n + (s.kind === 'send' ? s.length : 0), 0);
