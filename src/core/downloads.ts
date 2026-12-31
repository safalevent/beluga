import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BodyInput, type BodyOf, CHUNK_BYTES, MAX_DOWNLOAD_BYTES, type PicturePreview } from '../protocol.js';
import type { Location, Store } from './store.js';

export type Requester = <T>(to: string, body: BodyInput & { reqId: string }) => Promise<T>;

export const DEFAULT_DOWNLOAD_DIR = path.join(os.homedir(), 'Downloads', 'Beluga');

/** Strip anything that could escape the download folder or confuse the OS. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[^\w.\- ()]/g, '_').replace(/^\.+/, '_').slice(0, 120);
  return cleaned || 'download';
}

/** Pick `name`, `name (1)`, `name (2)`… so downloads never overwrite each other. */
export async function uniquePath(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 0; ; i++) {
    const candidate = path.join(dir, i === 0 ? name : `${stem} (${i})${ext}`);
    try {
      await fs.access(candidate);
    } catch {
      return candidate;
    }
  }
}

/** Pull a whole file in end-to-end encrypted chunks (binary-safe), refusing anything over `max` bytes. */
export async function fetchBytes(at: Location, request: Requester, max: number, onProgress?: (received: number, total: number) => void): Promise<Buffer> {
  const parts: Buffer[] = [];
  let offset = 0;
  let total = 0;
  do {
    const chunk = await request<BodyOf<'fs_chunk'>>(at.owner, { kind: 'fs_fetch', reqId: randomUUID(), share: at.share, path: at.path, offset });
    total = chunk.total ?? 0;
    if (total > max) throw new Error('File is too large');
    const data = Buffer.from(chunk.data ?? '', 'base64');
    if (chunk.offset !== offset || (data.length === 0 && offset < total)) throw new Error('Transfer got out of sync');
    parts.push(data);
    offset += data.length;
    onProgress?.(offset, total);
  } while (offset < total);
  return Buffer.concat(parts);
}

/** How many pictures come from friends at once: the rest wait, so messages on the same link never do. */
const PICTURES_AT_ONCE = 2;
let coming = 0;
const waiting: Array<() => void> = [];

async function inTurn<T>(fetch: () => Promise<T>): Promise<T> {
  if (coming >= PICTURES_AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else coming++;
  try {
    return await fetch();
  } finally {
    // The turn goes to the next one waiting, or is given back.
    const next = waiting.shift();
    if (next) next();
    else coming--;
  }
}

export interface FetchedPicture {
  readonly bytes: Buffer;
  /** Set when `bytes` are a small preview: what it was made from. */
  readonly preview?: PicturePreview;
}

/**
 * A friend's picture (BLG-1970). `small`: a preview their computer makes will do, a few tens of KB in
 * one piece. An older Beluga there doesn't know the word and starts on the picture itself, which is
 * then fetched whole, as before.
 */
export function fetchPicture(at: Location, request: Requester, max: number, small: boolean): Promise<FetchedPicture> {
  return inTurn(async () => {
    if (!small) return { bytes: await fetchBytes(at, request, max) };
    let preview: PicturePreview | undefined;
    const asking: Requester = async <T>(to: string, body: BodyInput & { reqId: string }): Promise<T> => {
      const chunk = await request<BodyOf<'fs_chunk'>>(to, body.kind === 'fs_fetch' && body.offset === 0 ? { ...body, preview: true } : body);
      preview ??= chunk.preview;
      return chunk as T;
    };
    const bytes = await fetchBytes(at, asking, max);
    return { bytes, ...(preview ? { preview } : {}) };
  });
}

/**
 * Pulls a file from a friend's share in end-to-end encrypted chunks and saves it
 * under ~/Downloads/Beluga/<friend>/, or exactly at `opts.to` (an absolute path you picked in a
 * Save dialog, which already asked about replacing a file there). Progress is mirrored into the store.
 */
export async function downloadFile(
  at: Location,
  from: string,
  request: Requester,
  store: Store,
  baseDir: string = DEFAULT_DOWNLOAD_DIR,
  opts: { to?: string } = {},
): Promise<string> {
  const id = randomUUID();
  const name = opts.to ? path.basename(opts.to) : safeFileName(at.path);
  store.dispatch({ type: 'transfer', transfer: { id, name, from, received: 0, total: 0, status: 'active' } });
  let offset = 0;
  let total = 0;
  try {
    const bytes = await fetchBytes(at, request, MAX_DOWNLOAD_BYTES, (received, size) => {
      offset = received;
      total = size;
      store.dispatch({ type: 'transfer', transfer: { id, name, from, received, total, status: 'active' } });
    });
    const target = opts.to ?? (await freshTarget(baseDir, from, name));
    await fs.writeFile(target, bytes);
    store.dispatch({ type: 'transfer', transfer: { id, name, from, received: total, total, status: 'done', savedTo: target } });
    return target;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    store.dispatch({ type: 'transfer', transfer: { id, name, from, received: offset, total, status: 'failed', error } });
    throw err;
  }
}

/** A new file under `baseDir/<friend>/` that doesn't replace anything. */
async function freshTarget(baseDir: string, from: string, name: string): Promise<string> {
  const dir = path.join(baseDir, safeFileName(from));
  await fs.mkdir(dir, { recursive: true });
  return uniquePath(dir, name);
}

export const chunkSize = CHUNK_BYTES;
