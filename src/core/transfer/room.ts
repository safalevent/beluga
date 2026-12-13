import { randomUUID } from 'node:crypto';
import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { type BodyInput, type BodyOf, CHUNK_BYTES } from '../../protocol.js';
import type { TransferPath } from '../../shared/transfer-policy.js';
import { type Requester, safeFileName } from '../downloads.js';
import type { ShareService } from '../shares.js';
import { PARTIAL_TTL_MS, type Source, sha256OfFile } from './partial.js';
import { FatalTransferError, type Piece } from './pull.js';
import { type OutHandle, type TransferRegistry, sourceKey } from './registry.js';

/**
 * Files between people in a room, or friends on the network (get_peer_file, send_file), at any
 * size (BLG-1294). The sender copies the file into a private one-person share (a clone on APFS,
 * so a big file costs no extra disk), with its SHA-256, kept for a day and across restarts; the
 * receiver pulls it a piece at a time through the shared registry (asked first when big, a disk
 * check, resumable, progress on both sides, cancel from either).
 */

export interface RoomTransferDeps {
  readonly selfId: () => string;
  readonly send: (body: BodyInput, opts: { to: string }) => boolean;
  readonly request: Requester;
  readonly shares: ShareService;
  readonly transfers: TransferRegistry;
  readonly name: (peerId: string) => string;
  /** Where the sender's copies wait (~/.beluga/outbox). */
  readonly outbox: string;
  readonly now?: () => number;
  /** After the last piece went, how long its copy stays (a receiver whose check failed may ask again). */
  readonly doneGraceMs?: number;
}

const OutboxMeta = z.object({
  share: z.string(),
  to: z.string(),
  name: z.string(),
  size: z.number().int().min(0),
  sha256: z.string(),
  expiresAt: z.number(),
});
type OutboxMeta = z.infer<typeof OutboxMeta>;

export interface Offered {
  readonly share: string;
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  /** Its id on your side (x_…): the agent can wait_for or cancel it. */
  readonly transferId: string;
}

export interface PullRequest {
  readonly from: string;
  readonly share: string;
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly sha256?: string;
  readonly kind: TransferPath;
  readonly explicitAsk?: boolean;
  readonly alwaysAsk?: boolean;
  /** The folder it lands in. */
  readonly dir: string;
  /** Exactly here (a path you picked in a Save dialog). */
  readonly exact?: string;
  readonly conversation?: string;
}

/** A piece didn't come for a reason asking again could fix (a drop): anything else ends it. */
const TRANSIENT = /did not respond in time|not connected|timed out|offline/i;

export class RoomTransfers {
  private readonly out = new Map<string, { meta: OutboxMeta; handle: OutHandle; dir: string }>();

  constructor(private readonly deps: RoomTransferDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  // ------------------------------------------------------------------ sending

  /** Put a file in a private share only `to` may open; → what the offer tells them. */
  async offer(real: string, to: string, size: number, conversation?: string): Promise<Offered> {
    const id = randomUUID().slice(0, 12);
    const dir = path.join(this.deps.outbox, id);
    const name = safeFileName(path.basename(real));
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const copy = path.join(dir, name);
    // A clone on APFS (no extra disk), a plain copy elsewhere: what's sent can't change under it.
    await fs.copyFile(real, copy, fsConstants.COPYFILE_FICLONE);
    await fs.chmod(copy, 0o600);
    const sha256 = await sha256OfFile(copy);
    const share = `out-${id}`;
    const meta: OutboxMeta = {
      share,
      to,
      name,
      size,
      sha256,
      expiresAt: this.now() + PARTIAL_TTL_MS,
    };
    await fs.writeFile(this.metaPath(id), JSON.stringify(meta), {
      mode: 0o600,
    });
    const handle = this.serve(meta, dir, conversation);
    return { share, path: name, name, size, sha256, transferId: handle.id };
  }

  /** They took a piece of a file you offered. */
  served(from: string, share: string, _path: string, upTo: number, total: number): void {
    const o = this.out.get(share);
    if (!o || o.meta.to !== from) return;
    o.handle.served(upTo);
    if (upTo >= total) {
      const t = setTimeout(() => void this.withdraw(share), this.deps.doneGraceMs ?? 10 * 60_000);
      t.unref?.();
    }
  }

  private serve(meta: OutboxMeta, dir: string, conversation?: string): OutHandle {
    this.deps.shares.upsert({
      name: meta.share,
      root: dir,
      writable: false,
      private: true,
      allowed: [meta.to],
    });
    const handle = this.deps.transfers.trackOut({
      peer: meta.to,
      peerName: this.deps.name(meta.to),
      name: meta.name,
      size: meta.size,
      key: sourceKey({ kind: 'room', share: meta.share, path: meta.name }),
      ...(conversation ? { conversation } : {}),
      stop: () => void this.withdraw(meta.share),
      tellOther: () =>
        this.deps.send(
          {
            kind: 'file_cancel',
            share: meta.share,
            path: meta.name,
            by: 'sender',
            reason: 'cancelled',
          },
          { to: meta.to },
        ),
    });
    this.out.set(meta.share, { meta, handle, dir });
    const left = meta.expiresAt - this.now();
    const t = setTimeout(() => void this.withdraw(meta.share), Math.max(0, left));
    t.unref?.();
    return handle;
  }

  /** Stop offering it: the share and its copy go. */
  private async withdraw(share: string): Promise<void> {
    const o = this.out.get(share);
    this.out.delete(share);
    this.deps.shares.remove(share);
    const id = share.replace(/^out-/, '');
    await fs.rm(path.join(this.deps.outbox, id), { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(this.metaPath(id), { force: true }).catch(() => undefined);
    if (o) o.handle.fail('No longer offered');
  }

  private metaPath(id: string): string {
    return path.join(this.deps.outbox, `${id}.offer.json`);
  }

  // ------------------------------------------------------------------ receiving

  /**
   * Pull a file they offered: shown at once (an id the agent can wait_for), then your yes if it's
   * big, the disk check, and the pieces. → the id, and where it lands once it's all there.
   */
  pull(req: PullRequest): { id: string; done: Promise<string> } {
    const source: Source = { kind: 'room', share: req.share, path: req.path };
    // Already coming (asked twice): the same transfer, not a second one on the same partial file.
    const already = this.deps.transfers.liveIn(req.from, sourceKey(source));
    if (already) return { id: already, done: this.deps.transfers.landed(already) };
    const peerName = this.deps.name(req.from);
    const id = this.deps.transfers.reserve({
      peer: req.from,
      peerName,
      name: req.name,
      size: req.size,
      key: sourceKey(source),
      ...(req.conversation ? { conversation: req.conversation } : {}),
    });
    const done = (async () => {
      const partial = await this.deps.transfers.partialOf(req.from, source);
      const admission = await this.deps.transfers.admit(
        {
          path: req.kind,
          peer: req.from,
          peerName,
          name: req.name,
          size: req.size,
          dest: req.exact ? path.dirname(req.exact) : req.dir,
          already: partial?.received ?? 0,
          ...(req.explicitAsk ? { explicitAsk: true } : {}),
          ...(req.alwaysAsk ? { alwaysAsk: true } : {}),
          ...(req.conversation ? { conversation: req.conversation } : {}),
        },
        this.deps.transfers.signalOf(id),
      );
      if (!admission.ok) {
        this.deps.transfers.refuse(id, {
          state: admission.reason === 'declined' ? 'declined' : 'failed',
          error: admission.message,
        });
        this.deps.send(
          {
            kind: 'file_cancel',
            share: req.share,
            path: req.path,
            by: 'receiver',
            reason: admission.reason === 'declined' ? 'declined' : 'failed',
          },
          { to: req.from },
        );
        throw new Error(admission.message);
      }
      return this.receive(id, req, source, peerName);
    })();
    // Callers that don't wait still get the end through the registry.
    done.catch(() => undefined);
    return { id, done };
  }

  private receive(id: string, req: Omit<PullRequest, 'kind'>, source: Source, peerName: string): Promise<string> {
    return this.deps.transfers.receive({
      id,
      peer: req.from,
      peerName,
      name: req.name,
      size: req.size,
      ...(req.sha256 ? { sha256: req.sha256 } : {}),
      source,
      dir: req.dir,
      ...(req.exact ? { exact: req.exact } : {}),
      ...(req.conversation ? { conversation: req.conversation } : {}),
      chunk: CHUNK_BYTES,
      fetch: (offset) => this.piece(req.from, req.share, req.path, req.size, offset),
      tellOther: (why) =>
        this.deps.send(
          {
            kind: 'file_cancel',
            share: req.share,
            path: req.path,
            by: 'receiver',
            reason: why,
          },
          { to: req.from },
        ),
    });
  }

  private async piece(from: string, share: string, file: string, size: number, offset: number): Promise<Piece> {
    let chunk: BodyOf<'fs_chunk'>;
    try {
      chunk = await this.deps.request<BodyOf<'fs_chunk'>>(from, {
        kind: 'fs_fetch',
        reqId: randomUUID(),
        share,
        path: file,
        offset,
      });
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (TRANSIENT.test(text)) throw err;
      throw new FatalTransferError(text);
    }
    if (chunk.offset !== offset) throw new Error('Transfer got out of sync');
    if ((chunk.total ?? 0) !== size) throw new FatalTransferError('The file changed on their side');
    const bytes = Buffer.from(chunk.data ?? '', 'base64');
    return {
      bytes,
      ...(chunk.sha ? { sha: chunk.sha } : {}),
      eof: offset + bytes.length >= size,
    };
  }

  // ------------------------------------------------------------------ cancel, restart

  /** The other side cancelled (or declined) a file between you. */
  onCancel(from: string, body: BodyOf<'file_cancel'>): void {
    const key = sourceKey({ kind: 'room', share: body.share, path: body.path });
    if (body.by === 'receiver') {
      const o = this.out.get(body.share);
      if (!o || o.meta.to !== from) return;
      if (body.reason === 'cancelled') this.deps.transfers.cancelledBy(from, key, 'out');
      else o.handle.fail(body.reason === 'declined' ? `${this.deps.name(from)} declined it` : `It didn't reach ${this.deps.name(from)}`);
      void this.withdraw(body.share);
      return;
    }
    this.deps.transfers.cancelledBy(from, key, 'in');
  }

  /**
   * Beluga started: files you offered within the last day are offered again (a receiver half way
   * carries on), older copies go; files coming to you from a room or a friend carry on from their last good piece.
   */
  async start(): Promise<void> {
    const names = await fs.readdir(this.deps.outbox).catch(() => [] as string[]);
    for (const n of names.filter((x) => x.endsWith('.offer.json'))) {
      const id = n.replace(/\.offer\.json$/, '');
      const raw = await fs.readFile(path.join(this.deps.outbox, n), 'utf8').catch(() => '');
      let meta: OutboxMeta | undefined;
      try {
        const parsed = OutboxMeta.safeParse(JSON.parse(raw));
        meta = parsed.success ? parsed.data : undefined;
      } catch {
        meta = undefined;
      }
      if (!meta || meta.expiresAt <= this.now()) await this.withdraw(`out-${id}`);
      else this.serve(meta, path.join(this.deps.outbox, id));
    }
    for (const j of await this.deps.transfers.partials.sweep()) {
      if (j.source.kind !== 'room') continue;
      // You said yes before it stopped: it carries on without asking again.
      const source = j.source;
      const req = {
        from: j.peer,
        share: source.share,
        path: source.path,
        name: j.name,
        size: j.size,
        ...(j.sha256 ? { sha256: j.sha256 } : {}),
        dir: j.dir,
        ...(j.exact ? { exact: j.exact } : {}),
        ...(j.conversation ? { conversation: j.conversation } : {}),
      };
      const peerName = j.peerName || this.deps.name(j.peer);
      const id = this.deps.transfers.reserve({
        peer: j.peer,
        peerName,
        name: j.name,
        size: j.size,
        key: sourceKey(source),
        id: j.id,
        ...(j.conversation ? { conversation: j.conversation } : {}),
      });
      void this.receive(id, req, source, peerName).catch(() => undefined);
    }
  }

  /** Whether a share is one of these one-file offers (still offered). */
  offers(share: string): boolean {
    return this.out.has(share);
  }
}
