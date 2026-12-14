import { ChunkDamagedError, PARTIAL_TTL_MS, type Partial } from './partial.js';

/**
 * Pull the rest of a file, a few pieces in flight, written strictly in order (BLG-1294). A piece
 * that doesn't come (a drop, a sleep, the other Mac restarting) is asked for again after a pause
 * that grows to 30 s, for as long as the partial file is kept: nothing starts over from zero.
 * Errors that won't change by asking again (the file is gone, it was cancelled) end it at once.
 */

export interface Piece {
  readonly bytes: Buffer;
  /** SHA-256 of the piece, as the sender read it. */
  readonly sha?: string;
  readonly eof?: boolean;
}

export type FetchPiece = (offset: number) => Promise<Piece>;

/** Asking again won't help: the transfer ends with this. */
export class FatalTransferError extends Error {}

/** It was cancelled (by you, the other side, or the agent). */
export class TransferCancelled extends FatalTransferError {
  constructor(readonly by: 'you' | 'them' | 'agent' = 'you') {
    super(by === 'them' ? 'They cancelled it' : 'Cancelled');
  }
}

export interface PullOptions {
  readonly partial: Partial;
  readonly fetch: FetchPiece;
  /** The size the sender's pieces have (the last one may be shorter). */
  readonly chunk: number;
  readonly window?: number;
  readonly signal: AbortSignal;
  readonly onProgress?: (received: number) => void;
  /** Called with true while it waits for the other side to answer again, false once pieces flow. */
  readonly onWaiting?: (waiting: boolean, why: string) => void;
  /** Give up after this long without a single good piece. */
  readonly stallMs?: number;
  readonly retryDelaysMs?: readonly number[];
  readonly now?: () => number;
}

const DEFAULT_DELAYS = [500, 1000, 2000, 5000, 10_000, 30_000];
const MAX_DAMAGED = 20;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    t.unref?.();
    signal.addEventListener('abort', done, { once: true });
    function done(): void {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}

type Settled = { ok: true; piece: Piece } | { ok: false; error: unknown };

function abortReason(signal: AbortSignal): Error {
  const r: unknown = signal.reason;
  return r instanceof Error ? r : new TransferCancelled();
}

/** Resolves once every byte is in the partial file (then call partial.finish()). */
export async function pull(opts: PullOptions): Promise<void> {
  const { partial, signal } = opts;
  const size = partial.journal.size;
  const now = opts.now ?? Date.now;
  const delays = opts.retryDelaysMs ?? DEFAULT_DELAYS;
  const width = Math.max(1, opts.window ?? 4);
  const stallMs = opts.stallMs ?? PARTIAL_TTL_MS;
  let lastGood = now();
  let failures = 0;
  /** Damaged pieces in a row: a link that spoils everything gives up rather than retrying for a day. */
  let damaged = 0;
  let waiting = false;

  const ask = (offset: number): Promise<Settled> =>
    opts.fetch(offset).then(
      (piece) => ({ ok: true as const, piece }),
      (error: unknown) => ({ ok: false as const, error }),
    );

  // One promise that settles on cancel, raced against each piece.
  const aborted = new Promise<Settled>((resolve) => {
    if (signal.aborted) resolve({ ok: false, error: abortReason(signal) });
    else signal.addEventListener('abort', () => resolve({ ok: false, error: abortReason(signal) }), { once: true });
  });

  while (partial.received < size) {
    if (signal.aborted) throw abortReason(signal);
    // A window of pieces from where the good bytes end.
    const queue: { offset: number; p: Promise<Settled> }[] = [];
    let next = partial.received;
    const fill = (): void => {
      while (queue.length < width && next < size) {
        queue.push({ offset: next, p: ask(next) });
        next += opts.chunk;
      }
    };
    fill();
    let broke: unknown;
    while (queue.length) {
      const head = queue.shift()!;
      const got = await Promise.race([head.p, aborted]);
      if (signal.aborted) throw abortReason(signal);
      if (!got.ok) {
        broke = got.error;
        break;
      }
      const { piece } = got;
      if (!piece.bytes.length && !piece.eof) {
        broke = new Error('An empty piece came');
        break;
      }
      try {
        await partial.write(head.offset, piece.bytes, piece.sha);
      } catch (err) {
        broke = err;
        break;
      }
      lastGood = now();
      failures = 0;
      damaged = 0;
      if (waiting) {
        waiting = false;
        opts.onWaiting?.(false, '');
      }
      opts.onProgress?.(partial.received);
      // A short piece mid-file: the window's offsets are off, start it again from here.
      if (queue.length && queue[0]!.offset !== partial.received) break;
      if (piece.eof && partial.received < size) {
        broke = new FatalTransferError('It came incomplete (the file got smaller there)');
        break;
      }
      fill();
    }
    if (broke === undefined) continue;
    if (broke instanceof FatalTransferError) throw broke;
    if (broke instanceof ChunkDamagedError && ++damaged >= MAX_DAMAGED) throw new FatalTransferError('Pieces keep coming damaged');
    if (broke instanceof Error && !(broke instanceof ChunkDamagedError) && /out of sync|more data came/i.test(broke.message)) throw new FatalTransferError(broke.message);
    // A drop: keep what came, wait, ask again.
    await partial.checkpoint();
    if (now() - lastGood > stallMs) throw new FatalTransferError(`No answer from them for ${Math.round(stallMs / 60_000)} min`);
    if (!waiting && failures >= 1) {
      waiting = true;
      opts.onWaiting?.(true, broke instanceof Error ? broke.message : String(broke));
    }
    await sleep(delays[Math.min(failures, delays.length - 1)]!, signal);
    failures++;
  }
  await partial.checkpoint();
}
