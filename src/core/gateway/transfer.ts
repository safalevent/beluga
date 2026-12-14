import { randomBytes } from 'node:crypto';
import { readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { TaskFile } from './model.js';
import { CHUNK_BYTES, type FileChunk, type FileGet, type GatewayMsgInput, type ResultFile } from './protocol.js';
import { sha256Hex, sha256OfFile } from '../transfer/partial.js';
import { FatalTransferError, type Piece } from '../transfer/pull.js';

/**
 * Files too big to come inline with a result (screenshots, builds, logs) travel in pieces over
 * the same link the task used: a friend's mesh link (Noise, end to end) or the room. The owner
 * offers each file under a random id, only to the person the task came from, for a day; the
 * requester pulls it a piece at a time (file_get → file_chunk), each piece with its SHA-256, and
 * checks the whole file's SHA-256 at the end before it gets its name. There is no size limit
 * (BLG-1294): over 32 MB the requester is asked first, and a drop or a restart on either side
 * carries on from the last good piece (offers are kept on disk; the requester keeps a journal).
 */

/** How long an offered file can be fetched. */
export const OFFER_TTL_MS = 24 * 60 * 60_000;
const MAX_OFFERS = 64;
/** How long one piece may take before it's asked for again (the pull waits through drops). */
export const CHUNK_TIMEOUT_MS = 20_000;

export const sha256File = sha256OfFile;

const Offer = z.object({
  taskId: z.string(),
  to: z.string(),
  path: z.string(),
  size: z.number().int().min(0),
  expiresAt: z.number(),
  served: z.number().default(0),
});
type Offer = z.infer<typeof Offer>;

/** Someone took pieces of a file you offered (progress on your side). */
export interface OfferListener {
  readonly served?: (ref: string, offer: Readonly<Offer>, upTo: number) => void;
}

/** The owner's side: files offered with results, served a piece at a time to whoever may have them. */
export class FileOffers {
  private readonly offers = new Map<string, Offer>();
  listener: OfferListener = {};

  /** `file`: where offers are kept, so a restart here doesn't strand a half-fetched file. */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly file?: string,
  ) {
    this.load();
  }

  /** Offer a file of a task's result to its requester; → the id and the checksum the result carries. */
  async offer(taskId: string, to: string, file: string): Promise<{ ref: string; sha256: string; size: number } | undefined> {
    const stat = await fs.stat(file).catch(() => undefined);
    if (!stat?.isFile()) return undefined;
    this.prune();
    if (this.offers.size >= MAX_OFFERS) {
      const oldest = [...this.offers.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
      if (oldest) this.offers.delete(oldest[0]);
    }
    const ref = randomBytes(12).toString('base64url');
    const sha256 = await sha256File(file);
    this.offers.set(ref, { taskId, to, path: file, size: stat.size, expiresAt: this.now() + OFFER_TTL_MS, served: 0 });
    this.save();
    return { ref, sha256, size: stat.size };
  }

  /** What was offered under this id (for a Cancel on your side). */
  get(ref: string): Readonly<Offer> | undefined {
    return this.offers.get(ref);
  }

  /** A piece someone asked for (or why they can't have it). */
  async chunk(from: string, msg: FileGet): Promise<GatewayMsgInput & { t: 'file_chunk' }> {
    const reply = (extra: { b64?: string; eof?: boolean; error?: string; sha?: string }): GatewayMsgInput & { t: 'file_chunk' } => ({ t: 'file_chunk', id: msg.id, ref: msg.ref, offset: msg.offset, ts: this.now(), ...extra });
    const offer = this.offers.get(msg.ref);
    // Unknown, someone else's, or for another task: the same answer, so nothing is learned.
    if (!offer || offer.to !== from || offer.taskId !== msg.id || offer.expiresAt <= this.now()) return reply({ error: 'That file is no longer available' });
    if (msg.offset > offer.size) return reply({ error: 'Past the end of the file' });
    // Asking for the same file over and over: it was had several times already.
    if (offer.served > offer.size * 4 + CHUNK_BYTES * 64) return reply({ error: 'That file was asked for too many times' });
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(offer.path, 'r');
      const buf = Buffer.alloc(Math.min(CHUNK_BYTES, offer.size - msg.offset));
      const { bytesRead } = buf.length ? await handle.read(buf, 0, buf.length, msg.offset) : { bytesRead: 0 };
      offer.served += bytesRead;
      const bytes = buf.subarray(0, bytesRead);
      this.listener.served?.(msg.ref, offer, msg.offset + bytesRead);
      return reply({ b64: bytes.toString('base64'), sha: sha256Hex(bytes), eof: msg.offset + bytesRead >= offer.size });
    } catch {
      return reply({ error: 'That file could not be read' });
    } finally {
      await handle?.close();
    }
  }

  /** One file is off (cancelled on either side). */
  dropRef(ref: string): void {
    if (this.offers.delete(ref)) this.save();
  }

  /** A task was cancelled: what it offered goes. */
  drop(taskId: string): void {
    for (const [ref, o] of this.offers) if (o.taskId === taskId) this.offers.delete(ref);
    this.save();
  }

  private prune(): void {
    const now = this.now();
    for (const [ref, o] of this.offers) if (o.expiresAt <= now) this.offers.delete(ref);
  }

  private load(): void {
    if (!this.file) return;
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      const parsed = z.record(z.string(), Offer).safeParse(raw);
      if (parsed.success) for (const [ref, o] of Object.entries(parsed.data)) if (o.expiresAt > this.now()) this.offers.set(ref, o);
    } catch {
      // None yet.
    }
  }

  private save(): void {
    if (!this.file) return;
    const file = this.file;
    const body = JSON.stringify(Object.fromEntries(this.offers));
    void fs
      .mkdir(path.dirname(file), { recursive: true })
      .then(() => fs.writeFile(`${file}.tmp`, body, { mode: 0o600 }))
      .then(() => fs.rename(`${file}.tmp`, file))
      .catch(() => undefined);
  }
}

export interface Wanted {
  readonly name: string;
  readonly ref: string;
  readonly size: number;
  readonly sha256?: string;
}

export interface Fetched {
  readonly name: string;
  readonly size: number;
  readonly path?: string;
  readonly error?: string;
}

type Waiter = { resolve: (msg: FileChunk) => void; reject: (err: Error) => void; timer: NodeJS.Timeout };

export interface AskerDeps {
  readonly send: (to: string, msg: GatewayMsgInput) => boolean;
  readonly now?: () => number;
  readonly chunkTimeoutMs?: number;
}

/** The requester's side: ask for one piece of a result's file; the shared pull (core/transfer) asks again after a drop. */
export class PieceAsker {
  private readonly waiting = new Map<string, Waiter>();
  private stopped = false;

  constructor(private readonly deps: AskerDeps) {}

  stop(): void {
    this.stopped = true;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.reject(new Error('Beluga stopped'));
    }
    this.waiting.clear();
  }

  /** A piece arrived (only from the person the file is fetched from: the key says who). */
  onChunk(from: string, msg: FileChunk): void {
    const key = `${from}:${msg.id}:${msg.ref}:${msg.offset}`;
    const w = this.waiting.get(key);
    if (!w) return;
    clearTimeout(w.timer);
    this.waiting.delete(key);
    w.resolve(msg);
  }

  /** One piece; a timeout or a link that's down rejects (asked again), an answer saying no is final. */
  async piece(from: string, taskId: string, ref: string, offset: number): Promise<Piece> {
    if (this.stopped) throw new Error('Beluga stopped');
    const key = `${from}:${taskId}:${ref}:${offset}`;
    const got = await new Promise<FileChunk>((resolve, reject) => {
      // The same piece asked again (a window started over): the older ask gives way, its timer with it.
      const older = this.waiting.get(key);
      if (older) {
        clearTimeout(older.timer);
        older.reject(new Error('asked again'));
      }
      const mine: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          if (this.waiting.get(key) === mine) this.waiting.delete(key);
          reject(new Error('No answer in time'));
        }, this.deps.chunkTimeoutMs ?? CHUNK_TIMEOUT_MS),
      };
      mine.timer.unref?.();
      this.waiting.set(key, mine);
      if (!this.deps.send(from, { t: 'file_get', id: taskId, ref, offset, ts: (this.deps.now ?? Date.now)() })) {
        clearTimeout(mine.timer);
        if (this.waiting.get(key) === mine) this.waiting.delete(key);
        reject(new Error('Not connected'));
      }
    });
    if (got.error) throw new FatalTransferError(got.error);
    return { bytes: Buffer.from(got.b64, 'base64'), ...(got.sha ? { sha: got.sha } : {}), eof: got.eof };
  }
}

/** The files of a result to fetch in pieces (any size: the requester is asked about big ones). */
export function wantedFiles(files: readonly ResultFile[]): Wanted[] {
  return files.flatMap((f) => (!f.ref || f.b64 ? [] : [{ name: f.name, ref: f.ref, size: f.size, ...(f.sha256 ? { sha256: f.sha256 } : {}) }]));
}

/** The result's files in its order: those that came inline (saved), those fetched, those that didn't come. */
export function mergeFiles(files: readonly ResultFile[], inline: readonly TaskFile[], wanted: readonly Wanted[], fetched: readonly Fetched[]): TaskFile[] {
  const byRef = new Map(wanted.map((w, i) => [w.ref, fetched[i]]));
  const inlineFiles = files.filter((f) => !f.ref || f.b64);
  return files.map((f) => {
    const image = f.image ? { image: true } : {};
    const got = f.ref && !f.b64 ? byRef.get(f.ref) : undefined;
    if (got) return { name: got.path ? path.basename(got.path) : got.name, size: got.size, ...(got.path ? { path: got.path } : {}), ...image };
    return inline[inlineFiles.indexOf(f)] ?? { name: f.name, size: f.size, ...image };
  });
}
