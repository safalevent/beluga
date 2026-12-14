import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { uniquePath } from '../downloads.js';

/**
 * A file coming in pieces, kept so a drop, a sleep or a restart carries on from the last good
 * piece (BLG-1294). The bytes go to a hidden ".<name>.<id>.beluga-part" next to where the file
 * lands (the same disk, so the last step is a rename), and a small journal in
 * ~/.beluga/transfers/ says how far it got. Only after the whole file's SHA-256 checks out does
 * it get its real name: a partial file never shows at the final path.
 */

/** How to ask for the rest again: opaque to this file, read by whoever resumes it. */
export const Source = z.union([z.object({ kind: z.literal('gateway'), taskId: z.string(), ref: z.string() }), z.object({ kind: z.literal('room'), share: z.string(), path: z.string() })]);
export type Source = z.infer<typeof Source>;

export const Journal = z.object({
  id: z.string().regex(/^x_[\w-]{6,40}$/),
  peer: z.string(),
  peerName: z.string().default(''),
  source: Source,
  name: z.string().min(1).max(255),
  size: z.number().int().min(0),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** The folder it lands in, or the exact path you picked in a Save dialog. */
  dir: z.string(),
  exact: z.string().optional(),
  part: z.string(),
  received: z.number().int().min(0),
  /** It checked out and is being given its name here: a crash just after leaves it there, not to fetch again. */
  landedAt: z.string().optional(),
  /** The conversation that asked (where its agent hears the end). */
  conversation: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Journal = z.infer<typeof Journal>;

/** How long a partial file waits to be resumed before it's cleaned up. */
export const PARTIAL_TTL_MS = 24 * 60 * 60_000;
/** Journal writes: at most this often (the bytes themselves are written as they come). */
const JOURNAL_EVERY_MS = 1000;
const JOURNAL_EVERY_BYTES = 8 * 1024 * 1024;

export const newTransferId = (): string => `x_${randomBytes(9).toString('base64url')}`;
export const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('end', () => resolve())
      .on('error', reject);
  });
  return hash.digest('hex');
}

/** The same file from the same place: a journal to carry on. */
const sameSource = (a: Source, b: Source): boolean => JSON.stringify(a) === JSON.stringify(b);

export interface OpenSpec {
  readonly peer: string;
  readonly peerName?: string;
  readonly source: Source;
  readonly name: string;
  readonly size: number;
  readonly sha256?: string;
  readonly dir: string;
  readonly exact?: string;
  readonly conversation?: string;
  /** Use this id (a transfer already shown under it). */
  readonly id?: string;
}

export class PartialFiles {
  constructor(
    readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {}

  private journalPath(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  async list(): Promise<Journal[]> {
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    const out: Journal[] = [];
    for (const n of names) {
      if (!n.endsWith('.json') || !n.startsWith('x_')) continue;
      const raw = await fs.readFile(path.join(this.dir, n), 'utf8').catch(() => '');
      try {
        const parsed = Journal.safeParse(JSON.parse(raw));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // A journal cut short by a crash: swept below.
      }
    }
    return out;
  }

  /** Remove partial files nobody resumed in time (and broken journals); → the ones still worth resuming. */
  async sweep(ttlMs = PARTIAL_TTL_MS): Promise<Journal[]> {
    const live: Journal[] = [];
    for (const j of await this.list()) {
      if (this.now() - j.updatedAt > ttlMs) await this.remove(j);
      else live.push(j);
    }
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    const known = new Set(live.map((j) => `${j.id}.json`));
    for (const n of names) if (n.endsWith('.json') && !known.has(n)) await fs.rm(path.join(this.dir, n), { force: true });
    return live;
  }

  async remove(j: Journal): Promise<void> {
    await fs.rm(j.part, { force: true }).catch(() => undefined);
    await fs.rm(this.journalPath(j.id), { force: true }).catch(() => undefined);
  }

  /** Start a file, or carry on with one from the same source that stopped part way. */
  async open(spec: OpenSpec): Promise<Partial> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const old = (await this.list()).find((j) => j.peer === spec.peer && sameSource(j.source, spec.source) && j.size === spec.size && j.sha256 === spec.sha256);
    // Carried on only when it's the same file to the same place, and its checksum can prove it whole.
    const sameFile = old && old.sha256 && old.dir === spec.dir && old.exact === spec.exact;
    if (old && sameFile && old.landedAt) {
      const st = await fs.stat(old.landedAt).catch(() => undefined);
      if (st?.size === old.size) return new Partial({ ...old, received: old.size }, this, old.landedAt);
    }
    if (old && sameFile && !old.landedAt) {
      const st = await fs.stat(old.part).catch(() => undefined);
      // The bytes on disk are at least as far as the journal says: cut any half-written piece after it.
      if (st && st.size >= old.received) {
        await fs.truncate(old.part, old.received);
        const resumed = {
          ...old,
          ...(spec.conversation ? { conversation: spec.conversation } : {}),
          updatedAt: this.now(),
        };
        await this.save(resumed);
        return new Partial(resumed, this);
      }
    }
    if (old) await this.remove(old);
    const id = spec.id ?? newTransferId();
    await fs.mkdir(spec.exact ? path.dirname(spec.exact) : spec.dir, {
      recursive: true,
    });
    const partDir = spec.exact ? path.dirname(spec.exact) : spec.dir;
    const part = path.join(partDir, `.${spec.name}.${id.slice(2, 10)}.beluga-part`);
    await fs.writeFile(part, '', { mode: 0o600 });
    const j: Journal = {
      id,
      peer: spec.peer,
      peerName: spec.peerName ?? '',
      source: spec.source,
      name: spec.name,
      size: spec.size,
      ...(spec.sha256 ? { sha256: spec.sha256 } : {}),
      dir: spec.dir,
      ...(spec.exact ? { exact: spec.exact } : {}),
      part,
      received: 0,
      ...(spec.conversation ? { conversation: spec.conversation } : {}),
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    await this.save(j);
    return new Partial(j, this);
  }

  /** @internal */
  async save(j: Journal): Promise<void> {
    const file = this.journalPath(j.id);
    await fs.writeFile(`${file}.tmp`, JSON.stringify(j), { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
  }

  /** @internal */
  stamp(): number {
    return this.now();
  }
}

export class Partial {
  private handle: fs.FileHandle | undefined;
  private savedAt = 0;
  private savedBytes = 0;
  private closed = false;

  /** `landed`: it already has its name (a crash came between the rename and the journal's removal). */
  constructor(
    private j: Journal,
    private readonly files: PartialFiles,
    private readonly landed?: string,
  ) {
    this.savedBytes = j.received;
  }

  get journal(): Journal {
    return this.j;
  }

  get id(): string {
    return this.j.id;
  }

  /** Bytes good so far: the next piece starts here. */
  get received(): number {
    return this.j.received;
  }

  /** The next piece, in order. `sha`: its SHA-256 as the sender read it (checked when given). */
  async write(offset: number, bytes: Buffer, sha?: string): Promise<void> {
    if (this.closed) throw new Error('That transfer is over');
    if (offset !== this.j.received) throw new Error('Transfer got out of sync');
    if (offset + bytes.length > this.j.size) throw new Error('More data came than the file has');
    if (sha && sha256Hex(bytes) !== sha) throw new ChunkDamagedError();
    this.handle ??= await fs.open(this.j.part, 'r+');
    const { bytesWritten } = await this.handle.write(bytes, 0, bytes.length, offset);
    if (bytesWritten !== bytes.length) throw new Error('The disk took only part of a piece');
    const now = this.files.stamp();
    this.j = { ...this.j, received: offset + bytes.length, updatedAt: now };
    if (now - this.savedAt >= JOURNAL_EVERY_MS || this.j.received - this.savedBytes >= JOURNAL_EVERY_BYTES || this.j.received === this.j.size) await this.checkpoint();
  }

  /** Save how far it got (the bytes first, then the journal that points past them). */
  async checkpoint(): Promise<void> {
    if (this.closed) return;
    await this.handle?.sync().catch(() => undefined);
    await this.files.save(this.j);
    this.savedAt = this.files.stamp();
    this.savedBytes = this.j.received;
  }

  /** Stop for now (a drop, quitting): the journal keeps it for later. */
  async pause(): Promise<void> {
    await this.checkpoint();
    await this.release();
  }

  /** All of it came: check it whole, then give it its name. → where it is. */
  async finish(): Promise<string> {
    if (this.landed) {
      this.closed = true;
      await this.files.remove({ ...this.j, part: `${this.landed}.gone` });
      return this.landed;
    }
    if (this.j.received !== this.j.size) throw new Error('It came incomplete');
    await this.release();
    if (this.j.sha256) {
      const got = await sha256OfFile(this.j.part);
      if (got !== this.j.sha256) {
        await this.discard();
        throw new Error('It came damaged (checksum mismatch)');
      }
    }
    const target = this.j.exact ?? (await uniquePath(this.j.dir, this.j.name));
    // Said first, so a crash right after the rename doesn't fetch it all again.
    this.j = { ...this.j, landedAt: target };
    await this.files.save(this.j);
    await fs.rename(this.j.part, target);
    this.closed = true;
    await this.files.remove({ ...this.j, part: target + '.gone' });
    return target;
  }

  /** Cancelled or failed for good: the partial file and its journal go. */
  async discard(): Promise<void> {
    await this.release();
    this.closed = true;
    await this.files.remove(this.j);
  }

  private async release(): Promise<void> {
    const h = this.handle;
    this.handle = undefined;
    await h?.close().catch(() => undefined);
  }
}

/** A piece whose own SHA-256 didn't match: asked for again. */
export class ChunkDamagedError extends Error {
  constructor() {
    super('A piece came damaged');
  }
}
