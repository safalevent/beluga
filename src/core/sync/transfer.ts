import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { type BodyInput, type BodyOf, CHUNK_BYTES, type FsChunkRef } from '../../protocol.js';
import { DELTA_MIN_BYTES, type Segment, chunkFile, segments } from './chunks.js';
import { hashFile } from './hashes.js';

/**
 * Moving one file between this Mac and a friend's synced folder (BLG-1313, made lean in BLG-1373).
 * Cheapest first: a copy of a file the other side already has (a rename or a copy), then only the
 * chunks that changed (a big file edited in places), then the whole file, several pieces at a time.
 * Each way checks what it made against the content id before it's put in place.
 */

export type Requester = <T>(to: string, body: BodyInput & { reqId: string }) => Promise<T>;

/** The other side of a link: who, which folder, and what their Mac can do (its tree's `caps`). */
export interface Remote {
  readonly request: Requester;
  readonly owner: string;
  readonly share: string;
  readonly caps: ReadonlySet<string>;
}

/** Pieces asked for at once. */
export const PARALLEL = 4;

/** Most bytes one copied piece names (they're read at once on the other Mac to be checked). */
const REUSE_PIECE = 64 * 1024 * 1024;

/** A file moved: how it is now, its content id when it's known, and how many bytes went over. */
export interface Moved {
  readonly size: number;
  readonly mtime: number;
  readonly hash?: string;
  readonly sent: number;
}

const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

/** Run `fn` on each item, `n` at a time. */
async function pool<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

/** Copy `length` bytes from one open file to another, a few MB at a time. */
async function copyRange(src: fs.FileHandle, from: number, dst: fs.FileHandle, at: number, length: number): Promise<void> {
  const buf = Buffer.alloc(Math.min(length, 4 * 1024 * 1024));
  for (let done = 0; done < length; ) {
    const want = Math.min(buf.length, length - done);
    const { bytesRead } = await src.read(buf, 0, want, from + done);
    if (bytesRead === 0) throw new Error('The file here changed while it was used');
    await dst.write(buf, 0, bytesRead, at + done);
    done += bytesRead;
  }
}

async function readAt(handle: fs.FileHandle, at: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await handle.read(buf, got, length - got, at + got);
    if (bytesRead === 0) throw new Error('The file got shorter while it was sent');
    got += bytesRead;
  }
  return buf;
}

/** A file in their folder, cut into chunks: every page of it. */
export async function remoteChunks(remote: Remote, rel: string): Promise<{ size: number; hash: string; chunks: FsChunkRef[] }> {
  const chunks: FsChunkRef[] = [];
  let start: number | undefined = 0;
  let size = 0;
  let hash = '';
  while (start !== undefined) {
    const page: BodyOf<'fs_chunks_result'> = await remote.request<BodyOf<'fs_chunks_result'>>(remote.owner, { kind: 'fs_chunks', reqId: randomUUID(), share: remote.share, path: rel, start });
    if (start > 0 && (page.size !== size || page.hash !== hash)) throw new Error('The file there changed while it was read');
    size = page.size ?? 0;
    hash = page.hash ?? '';
    chunks.push(...(page.chunks ?? []));
    start = page.next;
  }
  return { size, hash, chunks };
}

/** One piece of their file: `length` bytes from `offset` (a whole piece when unset), checked. */
async function fetchPiece(remote: Remote, rel: string, offset: number, length?: number): Promise<{ data: Buffer; total: number }> {
  const chunk = await remote.request<BodyOf<'fs_chunk'>>(remote.owner, { kind: 'fs_fetch', reqId: randomUUID(), share: remote.share, path: rel, offset, ...(length ? { length } : {}) });
  const data = Buffer.from(chunk.data ?? '', 'base64');
  const total = chunk.total ?? 0;
  if (chunk.offset !== offset || (length !== undefined && data.length !== length) || (data.length === 0 && offset < total)) throw new Error('Transfer got out of sync');
  if (chunk.sha && sha(data) !== chunk.sha) throw new Error('A piece arrived damaged');
  return { data, total };
}

export interface PullOptions {
  /** Their file as their tree has it (its content id, when known). */
  readonly want?: { readonly size: number; readonly hash?: string };
  /** A file on this Mac with the same content id: copied here, nothing sent. */
  readonly copyFrom?: string;
}

/** Their file `rel` into place here at `abs`. */
export async function pullFile(remote: Remote, rel: string, abs: string, opts: PullOptions = {}): Promise<Moved> {
  await fs.mkdir(path.dirname(abs), { recursive: true });
  const part = `${abs}.beluga-part`;
  const done = async (hash: string | undefined, sent: number): Promise<Moved> => {
    await fs.rename(part, abs);
    const st = await fs.stat(abs);
    return { size: st.size, mtime: Math.round(st.mtimeMs), ...(hash ? { hash } : {}), sent };
  };
  try {
    const want = opts.want?.hash;
    if (want && opts.copyFrom) {
      await fs.copyFile(opts.copyFrom, part);
      if ((await hashFile(part)) === want) return await done(want, 0);
    }
    const basis = await fs.stat(abs).catch(() => undefined);
    if (remote.caps.has('chunks') && remote.caps.has('range') && basis?.isFile() && basis.size >= DELTA_MIN_BYTES && (opts.want?.size ?? 0) >= DELTA_MIN_BYTES) {
      return await done(...(await pullDelta(remote, rel, abs, part)));
    }
    return await done(...(await pullWhole(remote, rel, part, want)));
  } catch (err) {
    await fs.rm(part, { force: true });
    throw err;
  }
}

/** Only the chunks this Mac's copy lacks come over; the rest is taken from it. */
async function pullDelta(remote: Remote, rel: string, abs: string, part: string): Promise<[string, number]> {
  const theirs = await remoteChunks(remote, rel);
  const mine = await chunkFile(abs);
  const plan = segments(theirs.chunks, mine.chunks);
  const src = await fs.open(abs, 'r');
  const out = await fs.open(part, 'w');
  let sent = 0;
  try {
    await out.truncate(theirs.size);
    for (const s of plan) if (s.kind === 'reuse') await copyRange(src, s.from, out, s.at, s.length);
    await pool(
      plan.filter((s): s is Extract<Segment, { kind: 'send' }> => s.kind === 'send'),
      PARALLEL,
      async (s) => {
        const { data } = await fetchPiece(remote, rel, s.at, s.length);
        await out.write(data, 0, data.length, s.at);
        sent += data.length;
      },
    );
  } finally {
    await src.close();
    await out.close();
  }
  if ((await hashFile(part)) !== theirs.hash) throw new Error('The file arrived damaged');
  return [theirs.hash, sent];
}

/** The whole file: the first piece says how big it is, the rest come several at a time. */
async function pullWhole(remote: Remote, rel: string, part: string, want?: string): Promise<[string | undefined, number]> {
  const out = await fs.open(part, 'w');
  let sent = 0;
  try {
    const first = await fetchPiece(remote, rel, 0);
    await out.write(first.data, 0, first.data.length, 0);
    sent += first.data.length;
    const offsets: number[] = [];
    for (let at = first.data.length; at < first.total; at += CHUNK_BYTES) offsets.push(at);
    await pool(offsets, PARALLEL, async (at) => {
      const { data } = await fetchPiece(remote, rel, at, remote.caps.has('range') ? Math.min(CHUNK_BYTES, first.total - at) : undefined);
      await out.write(data, 0, data.length, at);
      sent += data.length;
    });
  } finally {
    await out.close();
  }
  if (want && (await hashFile(part)) !== want) throw new Error('The file arrived damaged');
  return [want, sent];
}

export interface PushOptions {
  /** This Mac's file's content id, when known: checked on their Mac before it's put in place. */
  readonly hash?: string;
  /** A file already in their folder with the same content id: copied there, nothing sent. */
  readonly copyFrom?: string;
  /** Their folder has a file at `rel` already: only the chunks that differ go. */
  readonly replaces?: boolean;
}

/** This Mac's file `abs` up to their folder as `rel`: → its size, and its time on each side. */
export async function pushFile(request: Requester, owner: string, share: string, rel: string, abs: string, opts: PushOptions = {}, caps: ReadonlySet<string> = new Set()): Promise<{ size: number; local: number; remote: number; hash?: string; sent: number }> {
  const before = await fs.stat(abs);
  if (!before.isFile()) throw new Error(`${path.basename(abs)} is not a file`);
  const local = Math.round(before.mtimeMs);
  const remote: Remote = { request, owner, share, caps };
  if (opts.copyFrom && opts.hash && caps.has('copy')) {
    const r = await request<BodyOf<'fs_op_result'>>(owner, { kind: 'fs_op', reqId: randomUUID(), share, path: rel, op: 'copy', from: opts.copyFrom, hash: opts.hash });
    return { size: r.size ?? before.size, local, remote: r.mtime ?? 0, hash: opts.hash, sent: 0 };
  }
  const handle = await fs.open(abs, 'r');
  try {
    const upload = randomUUID();
    const put = (b: { offset: number; data: string; sha: string; copy?: { from: number; length: number }; hash?: string }): Promise<BodyOf<'fs_put_result'>> =>
      request<BodyOf<'fs_put_result'>>(owner, { kind: 'fs_put', reqId: randomUUID(), share, path: rel, upload, total: before.size, ...b });
    if (opts.replaces && caps.has('chunks') && before.size >= DELTA_MIN_BYTES) {
      const theirs = await remoteChunks(remote, rel);
      const mine = await chunkFile(abs);
      if (mine.size !== before.size) throw new Error('The file changed while it was sent');
      let sent = 0;
      let result: BodyOf<'fs_put_result'> | undefined;
      const pieces = segments(mine.chunks, theirs.chunks).flatMap((s) => split(s));
      for (const [i, s] of pieces.entries()) {
        const data = await readAt(handle, s.at, s.length);
        const last = i === pieces.length - 1 ? { hash: mine.hash } : {};
        if (s.kind === 'reuse') result = await put({ offset: s.at, data: '', sha: sha(data), copy: { from: s.from, length: s.length }, ...last });
        else {
          result = await put({ offset: s.at, data: data.toString('base64'), sha: sha(data), ...last });
          sent += s.length;
        }
      }
      return { size: result?.size ?? before.size, local, remote: result?.mtime ?? 0, hash: mine.hash, sent };
    }
    let result: BodyOf<'fs_put_result'> | undefined;
    let offset = 0;
    do {
      const length = Math.min(CHUNK_BYTES, before.size - offset);
      const data = await readAt(handle, offset, length);
      const last = offset + length >= before.size && opts.hash ? { hash: opts.hash } : {};
      result = await put({ offset, data: data.toString('base64'), sha: sha(data), ...last });
      offset += length;
    } while (offset < before.size);
    return { size: result?.size ?? before.size, local, remote: result?.mtime ?? 0, ...(opts.hash ? { hash: opts.hash } : {}), sent: before.size };
  } finally {
    await handle.close();
  }
}

/** A reused run too big to check at once, cut in parts (sent runs are one piece already). */
function split(s: Segment): Segment[] {
  if (s.kind === 'send' || s.length <= REUSE_PIECE) return [s];
  const out: Segment[] = [];
  for (let d = 0; d < s.length; d += REUSE_PIECE) out.push({ kind: 'reuse', from: s.from + d, at: s.at + d, length: Math.min(REUSE_PIECE, s.length - d) });
  return out;
}
