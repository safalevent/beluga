import { appendFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { MAX_DOWNLOAD_BYTES } from '../protocol.js';
import { TooBig } from './bring-pack.js';
import type { BringNext, BringPiece, BringProject, SentAbout } from '../shared/bring.js';

/**
 * The factory's end of a project coming from a member's computer: each offer a message carried, whose
 * it is, and the bytes as they come. Only the member whose message it was is answered or heard, only
 * while their message waits for that project.
 */

/** An ask waits this long here for something to say (the caller's call waits 30 s). */
const POLL_MS = 15_000;
/** Nothing heard from the sender's computer for this long: it's gone. */
const SILENT_MS = 90_000;
const KEEP_MS = 60 * 60_000;

export interface Arrived {
  readonly file?: string;
  readonly size: number;
  readonly about: SentAbout;
}

interface Want {
  readonly dir: string;
  readonly have: readonly string[];
  readonly only?: 'branch';
  readonly onBytes: (got: number, size: number) => void;
  readonly done: (a: Arrived) => void;
  readonly fail: (err: Error) => void;
  size?: number;
  about?: SentAbout;
  got: number;
  heard: number;
}

interface Entry {
  readonly by: string;
  readonly at: number;
  state: 'waiting' | 'wanted' | 'over';
  want?: Want;
}

export class BringReceiver {
  private readonly offers = new Map<string, Entry>();
  private readonly waiting = new Set<() => void>();
  /** Pieces of one offer are written one after the other. */
  private readonly lanes = new Map<string, Promise<unknown>>();

  constructor(private readonly opts: { readonly pollMs?: number; readonly silentMs?: number } = {}) {}

  /** A message of member `by` carries these offers. An id that's known already stays whose it was. */
  register(by: string, projects: readonly BringProject[]): void {
    const now = Date.now();
    for (const [id, e] of this.offers) if (now - e.at > KEEP_MS && e.state !== 'wanted') this.offers.delete(id);
    for (const p of projects) if (p.offer && !this.offers.has(p.offer.id)) this.offers.set(p.offer.id, { by, at: now, state: 'waiting' });
    this.changed();
  }

  /** That project needs nothing (more) from the sender's computer. */
  over(id: string): void {
    const e = this.offers.get(id);
    if (!e) return;
    e.state = 'over';
    e.want = undefined;
    this.changed();
  }

  private changed(): void {
    for (const w of [...this.waiting]) w();
  }

  private mine(by: string | undefined, id: string): Entry | undefined {
    const e = this.offers.get(id);
    return by !== undefined && e?.by === by ? e : undefined;
  }

  private view(e: Entry | undefined): BringNext {
    if (!e) return { state: 'unknown' };
    return e.state === 'wanted' ? { state: 'wanted', off: e.want!.got, have: [...e.want!.have], ...(e.want!.only ? { only: e.want!.only } : {}) } : { state: e.state };
  }

  /** The sender's computer asks what to do about its offer: answered when there's something to say, or after a while. */
  async next(by: string | undefined, id: string): Promise<BringNext> {
    const until = Date.now() + (this.opts.pollMs ?? POLL_MS);
    for (;;) {
      const e = this.mine(by, id);
      if (e?.want) e.want.heard = Date.now();
      const left = until - Date.now();
      if ((e && e.state !== 'waiting') || left <= 0) return this.view(e);
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          this.waiting.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, left);
        this.waiting.add(wake);
      });
    }
  }

  /** One piece from the sender's computer → where it got to. */
  put(by: string | undefined, id: string, piece: BringPiece): Promise<BringNext> {
    const before = this.lanes.get(id) ?? Promise.resolve();
    const turn = before.catch(() => undefined).then(() => this.take(by, id, piece));
    this.lanes.set(id, turn);
    const end = (): void => void (this.lanes.get(id) === turn && this.lanes.delete(id));
    turn.then(end, end);
    return turn;
  }

  private async take(by: string | undefined, id: string, piece: BringPiece): Promise<BringNext> {
    const e = this.mine(by, id);
    const w = e?.want;
    if (!e || !w || e.state !== 'wanted') return this.view(e);
    w.heard = Date.now();
    if ('cannot' in piece) {
      w.fail(piece.cannot === 'too-big' ? new TooBig(piece.size ?? MAX_DOWNLOAD_BYTES, MAX_DOWNLOAD_BYTES) : new Error(piece.cannot === 'secrets' ? 'a commit you didn’t push has a file that holds secrets, so your computer sent nothing' : 'your computer couldn’t pack it'));
      return { state: 'over' };
    }
    if (piece.off === 0 && w.got === 0 && piece.about) {
      w.about = piece.about;
      w.size = piece.size;
    }
    // A piece that came before (its answer was lost), or one out of turn: said where it got to.
    if (piece.off !== w.got || !w.about) return this.view(e);
    const bytes = Buffer.from(piece.b64, 'base64');
    if (piece.size !== w.size || w.got + bytes.length > w.size || (!bytes.length && w.got < w.size)) {
      w.fail(new Error('what came over isn’t what was announced'));
      return { state: 'over' };
    }
    const file = path.join(w.dir, 'project.bundle');
    if (bytes.length) await appendFile(file, bytes, { mode: 0o600 });
    w.got += bytes.length;
    w.onBytes(w.got, w.size);
    if (w.got < w.size) return this.view(e);
    w.done({ ...(w.size ? { file } : {}), size: w.size, about: w.about });
    return { state: 'over' };
  }

  /** Ask the sender's computer for it, into `dir` (made here; the caller removes it). Rejects when it's stopped, can't be sent, or that computer goes quiet. */
  async want(id: string, dir: string, opts: { readonly have: readonly string[]; readonly only?: 'branch'; readonly signal?: AbortSignal; readonly onBytes: (got: number, size: number) => void }): Promise<Arrived> {
    const e = this.offers.get(id);
    if (!e || e.state !== 'waiting') throw new Error('its offer isn’t good any more');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const silent = this.opts.silentMs ?? SILENT_MS;
    let timer: NodeJS.Timeout | undefined;
    let stop: (() => void) | undefined;
    try {
      return await new Promise<Arrived>((done, fail) => {
        stop = () => fail(new Error('Stopped'));
        if (opts.signal?.aborted) return stop();
        opts.signal?.addEventListener('abort', stop, { once: true });
        const want: Want = { dir, have: opts.have, ...(opts.only ? { only: opts.only } : {}), onBytes: opts.onBytes, done, fail, got: 0, heard: Date.now() };
        e.want = want;
        e.state = 'wanted';
        timer = setInterval(() => Date.now() - want.heard > silent && fail(new Error('your computer went offline before all of it was here')), Math.min(1_000, silent));
        this.changed();
      });
    } finally {
      clearInterval(timer);
      if (stop) opts.signal?.removeEventListener('abort', stop);
      this.over(id);
      // A piece being written now ends before the caller removes the folder.
      await this.lanes.get(id)?.catch(() => undefined);
    }
  }
}

export const removeDir = (dir: string): Promise<void> => rm(dir, { recursive: true, force: true });
