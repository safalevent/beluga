import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { namesProofPicture } from '../core/attachments.js';
import { isSecretPath } from '../core/shares.js';
import { NotSaved, copyTroubleWords, keptWontDo } from './copy-errors.js';
import { type DownPiece, PAST_THE_END } from './uploads.js';
import type { Preview, PreviewHave } from './previews.js';

/**
 * Local copies of files on your other computers (BLG-1417). A chat that runs on another computer
 * names files by their path there (a screenshot in its scratch folder, a report): Copy Path, Show in
 * Finder and Open need a file on the device in front of you. So a file is fetched when it's used (or
 * shown, for pictures and files posted in the chat), a piece at a time over the door
 * (machines.download.piece, as Download does), into ~/.beluga/cache/computer-copies: one folder per
 * computer, a worktree's scratch file under `<worktree>/.beluga/scratch/…`, anything else under its
 * whole path. Nothing else of the scratch folder comes. A kept copy is used again while it's the same
 * as there (size and time changed, asked for without its bytes), and when the computer is offline.
 * One bigger than the asker's limit isn't fetched: its size is answered, for the screen to ask first.
 * A fetch says how far it is, and can be cancelled. Secrets are never fetched. Capped, the least used going first. A computer forgotten takes its copies with it.
 */

/** How much the copies keep, all computers together. */
export const COPIES_BYTES = 1024 * 1024 * 1024;
/** How long a copy used moments ago is used again without asking the computer. */
export const COPY_FRESH_MS = 10_000;

export type Call = (method: string, args: readonly unknown[]) => Promise<unknown>;

export interface CopyOptions {
  /** Not fetched when it's bigger than this (`big` says how big): asked first, or never when nobody asked for it. */
  readonly maxBytes?: number;
  /** How far the fetch is, after each piece. Not called for a kept copy. */
  readonly onProgress?: (received: number, total: number) => void;
}

export interface Copy {
  /** Where the copy is on this device. */
  readonly path: string;
  /** It's the kept copy: the computer couldn't be asked. */
  readonly offline?: boolean;
}

/** A picture's kept preview, and the picture's own size in pixels when the computer said it (BLG-1775). */
export interface PreviewCopy extends Copy {
  readonly w?: number;
  readonly h?: number;
}

/** What's kept beside a preview: the version it was made from, and the picture's own size. */
type KeptAbout = PreviewHave & Pick<PreviewCopy, 'w' | 'h'>;

const pixels = (p: { readonly w?: unknown; readonly h?: unknown }): Pick<PreviewCopy, 'w' | 'h'> => (typeof p.w === 'number' && typeof p.h === 'number' && p.w > 0 && p.h > 0 ? { w: p.w, h: p.h } : {});

/** Bigger than the asker's limit, so nothing came: its size there. */
export interface TooBig {
  readonly path?: undefined;
  readonly big: number;
}

export const CANCELLED = 'Cancelled';

/**
 * How many pieces of a copy are asked for at once. One at a time, the link sat idle for a round trip
 * after each (BLG-1775); not many more, so what you type to that computer isn't stuck behind them.
 */
const PIECES_AT_ONCE = 3;

interface Fetching {
  readonly job: Promise<Copy | TooBig>;
  readonly abort: AbortController;
  /** Everyone who asked for it hears how far it is. */
  readonly progress: Set<NonNullable<CopyOptions['onProgress']>>;
}

export interface FileCopiesOptions {
  readonly dir: string;
  readonly maxBytes?: number;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

const folderOf = (machine: string): string => createHash('sha256').update(`computer\0${machine}`).digest('hex').slice(0, 24);

/** One part of a path, as a file name on any system (never `.` or `..`, nothing Windows refuses). */
const part = (s: string): string => {
  const clean = s.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, (m) => '_'.repeat(m.length));
  return !clean || clean === '.' || clean === '..' ? '_' : clean.slice(0, 200);
};

/**
 * Where a file of computer `machine` (its path there, Mac, Linux or Windows) is kept under `dir`:
 * a scratch file as `<machine>/<worktree>/.beluga/scratch/<rest>`, anything else as
 * `<machine>/files/<its whole path>`. Undefined for a path that isn't whole.
 */
export function copyPathOf(dir: string, machine: string, remote: string): string | undefined {
  const parts = remote.replace(/\\/g, '/').split('/');
  const whole = remote.startsWith('/') || /^[A-Za-z]:\//.test(remote.replace(/\\/g, '/')) || remote.startsWith('\\\\');
  if (!whole || parts.includes('..')) return undefined;
  const named = parts.filter((p) => p && p !== '.');
  if (!named.length) return undefined;
  const at = named.findIndex((p, i) => p === '.beluga' && named[i + 1] === 'scratch');
  const kept = at > 0 ? [named[at - 1]!, ...named.slice(at)] : ['files', ...named];
  return path.join(dir, folderOf(machine), ...kept.map(part));
}

/** Where a picture's preview (BLG-1424) is kept under `dir`: `<machine>/previews/<hash of its path>`, its version beside it. */
export function previewPathOf(dir: string, machine: string, remote: string): string {
  return path.join(dir, folderOf(machine), 'previews', createHash('sha256').update(remote).digest('hex').slice(0, 32));
}

const EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };

/** `call`, given up on at once when `signal` aborts (a piece over a slow link can take a while). */
const cancellable =
  (call: Call, signal: AbortSignal): Call =>
  (method, args) =>
    new Promise((resolve, reject) => {
      const stop = (): void => reject(new Error(CANCELLED));
      if (signal.aborted) return stop();
      signal.addEventListener('abort', stop, { once: true });
      void call(method, args)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', stop));
    });

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A step on this computer's own disk, told apart from what the other computer answers. */
const saving = <T>(step: Promise<T>): Promise<T> =>
  step.catch((err: unknown) => {
    throw new NotSaved(errorText(err));
  });

export class FileCopies {
  /** Copies being fetched now, by where they go: two asks for one file share the fetch. */
  private readonly inFlight = new Map<string, Fetching>();
  /** Previews being fetched now, by where they go. */
  private readonly previewing = new Map<string, Promise<PreviewCopy>>();
  /** When each copy was last checked against the computer. */
  private readonly checked = new Map<string, number>();
  private trimming?: Promise<void>;

  constructor(private readonly opts: FileCopiesOptions) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /**
   * A local copy of `remote` on computer `machine` (named `name` in what it says), fetched through
   * `call` when it's not kept or changed there. Offline: the kept copy, else an error that says so.
   */
  async fetch(machine: string, name: string, remote: string, call: Call, opts?: CopyOptions & { readonly maxBytes?: undefined }): Promise<Copy>;
  async fetch(machine: string, name: string, remote: string, call: Call, opts?: CopyOptions): Promise<Copy | TooBig>;
  async fetch(machine: string, name: string, remote: string, call: Call, opts: CopyOptions = {}): Promise<Copy | TooBig> {
    const file = path.basename(remote.replace(/\\/g, '/'));
    if (isSecretPath(remote) && !namesProofPicture(remote)) throw new Error(`${file} holds secrets, so it stays on ${name}`);
    const to = copyPathOf(this.opts.dir, machine, remote);
    if (!to) throw new Error(`Name the file on ${name} by its whole path`);
    const running = this.inFlight.get(to);
    if (running) {
      if (opts.onProgress) running.progress.add(opts.onProgress);
      const got = await running.job;
      // The one under way had a smaller limit than this ask.
      return got.path === undefined && (opts.maxBytes === undefined || got.big <= opts.maxBytes) ? this.fetch(machine, name, remote, call, opts) : got;
    }
    const abort = new AbortController();
    const progress: Fetching['progress'] = new Set(opts.onProgress ? [opts.onProgress] : []);
    const job = this.get(name, file, remote, to, cancellable(call, abort.signal), opts.maxBytes, (n, total) => progress.forEach((say) => say(n, total))).finally(() => this.inFlight.delete(to));
    this.inFlight.set(to, { job, abort, progress });
    return job;
  }

  /** Stop fetching `remote` of computer `machine` → whether it was being fetched. Nothing half-done is left. */
  cancel(machine: string, remote: string): boolean {
    const running = this.inFlight.get(copyPathOf(this.opts.dir, machine, remote) ?? '');
    running?.abort.abort();
    return Boolean(running);
  }

  private async get(name: string, file: string, remote: string, to: string, call: Call, maxBytes: number | undefined, say: (received: number, total: number) => void): Promise<Copy | TooBig> {
    const found = await fs.stat(to).catch(() => undefined);
    const kept = found?.isFile() ? found : undefined;
    if (kept && this.now() - (this.checked.get(to) ?? -Infinity) < COPY_FRESH_MS) return this.used(to, kept.mtimeMs);
    let changed = false;
    try {
      // Asked at the kept copy's end: an unchanged file answers with its size and time, no bytes.
      let first = await this.pieceAt(call, remote, kept?.size ?? 0);
      if (kept && first && first.total === kept.size && (first.mtime === undefined || Math.floor(kept.mtimeMs) === first.mtime)) {
        this.checked.set(to, this.now());
        return await this.used(to, kept.mtimeMs);
      }
      changed = true;
      // It changed: from its start (one that got shorter had no such piece).
      if (kept || !first) first = (await call('machines.download.piece', [remote, 0])) as DownPiece;
      if (maxBytes !== undefined && first.total > maxBytes) return { big: first.total };
      await this.download(to, remote, call, first, say);
    } catch (err) {
      if (errorText(err) === CANCELLED) throw err;
      // The kept copy only stands in when the computer couldn't say: not once it's known to be old, taken away from you there, or gone.
      if (kept && !changed && !keptWontDo(err)) return { ...(await this.used(to, kept.mtimeMs)), offline: true };
      throw new Error(copyTroubleWords(err, file, name));
    }
    this.checked.set(to, this.now());
    this.trimSoon();
    return { path: to };
  }

  /** The piece at `off`; undefined when the file there is shorter than that now. */
  private async pieceAt(call: Call, remote: string, off: number): Promise<DownPiece | undefined> {
    try {
      return (await call('machines.download.piece', [remote, off])) as DownPiece;
    } catch (err) {
      if (off > 0 && errorText(err) === PAST_THE_END) return undefined;
      throw err;
    }
  }

  /**
   * A small preview of the picture `remote` on computer `machine` (BLG-1424), made there at most
   * `px` on its longest side: the whole file does not move. Kept here, and asked for again with the
   * version kept, so an unchanged picture comes with no bytes. Offline: the kept one, else an error.
   */
  async preview(machine: string, name: string, remote: string, px: number, call: Call): Promise<PreviewCopy> {
    const file = path.basename(remote.replace(/\\/g, '/'));
    if (isSecretPath(remote) && !namesProofPicture(remote)) throw new Error(`${file} holds secrets, so it stays on ${name}`);
    const base = previewPathOf(this.opts.dir, machine, remote);
    const key = `${base}.preview`;
    const running = this.previewing.get(key);
    if (running) return running;
    const job = this.getPreview(name, file, remote, base, px, call).finally(() => this.previewing.delete(key));
    this.previewing.set(key, job);
    return job;
  }

  private async getPreview(name: string, file: string, remote: string, base: string, px: number, call: Call): Promise<PreviewCopy> {
    const kept = await this.keptPreview(base);
    const again = async (): Promise<PreviewCopy> => ({ ...(await this.used(kept!.path, kept!.mtimeMs)), ...pixels(kept!.about) });
    if (kept && this.now() - (this.checked.get(base) ?? -Infinity) < COPY_FRESH_MS) return again();
    let got: Preview;
    try {
      got = (await call('machines.download.thumb', [remote, px, ...(kept ? [{ total: kept.about.total, mtime: kept.about.mtime }] : [])])) as Preview;
    } catch (err) {
      if (kept && !keptWontDo(err)) return { ...(await again()), offline: true };
      throw new Error(copyTroubleWords(err, file, name));
    }
    const about: KeptAbout = { total: got.total, mtime: got.mtime, ...pixels(got) };
    const note = (): Promise<void> => fs.writeFile(`${base}.json`, JSON.stringify(about), { mode: 0o600 });
    if (got.same && kept) {
      this.checked.set(base, this.now());
      // One kept from before pictures said their size: noted now.
      if (about.w && !kept.about.w) await note();
      return { ...(await again()), ...pixels(got) };
    }
    if (got.same) throw new Error(`Can’t show ${file}: try again`);
    const to = `${base}${EXT[got.mime] ?? '.jpg'}`;
    await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    const tmp = `${to}.${process.pid}.part`;
    await fs.writeFile(tmp, Buffer.from(got.b64, 'base64'), { mode: 0o600 });
    await fs.rename(tmp, to);
    if (kept && kept.path !== to) await fs.rm(kept.path, { force: true });
    await note();
    this.checked.set(base, this.now());
    this.trimSoon();
    return { path: to, ...pixels(got) };
  }

  /** The preview kept for `base`, with the version of the picture it was made from. */
  private async keptPreview(base: string): Promise<{ path: string; mtimeMs: number; about: KeptAbout } | undefined> {
    const have = await fs
      .readFile(`${base}.json`, 'utf8')
      .then((t) => JSON.parse(t) as KeptAbout)
      .catch(() => undefined);
    if (!have || typeof have.total !== 'number' || typeof have.mtime !== 'number') return undefined;
    for (const ext of new Set(Object.values(EXT))) {
      const st = await fs.stat(`${base}${ext}`).catch(() => undefined);
      if (st?.isFile()) return { path: `${base}${ext}`, mtimeMs: st.mtimeMs, about: { total: have.total, mtime: have.mtime, ...pixels(have) } };
    }
    return undefined;
  }

  /** The kept copy, marked as used now (the least used go first). */
  private async used(to: string, mtimeMs: number): Promise<Copy> {
    await fs.utimes(to, this.now() / 1000, mtimeMs / 1000).catch(() => undefined);
    return { path: to };
  }

  /** The whole file into `to`, written beside it first so a half-done copy is never used. */
  private async download(to: string, remote: string, call: Call, first: DownPiece, say: (received: number, total: number) => void): Promise<void> {
    const tmp = `${to}.${process.pid}.part`;
    await saving(fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 }).then(() => fs.rm(tmp, { force: true })));
    try {
      // Asked for a few ahead, written in order. All but the last are as long as the first.
      const step = Buffer.byteLength(first.b64, 'base64');
      let next = first.eof || !step ? Infinity : step;
      // As it is now: a log can grow while it's copied.
      let { total } = first;
      const coming: Array<Promise<DownPiece>> = [];
      const askAhead = (): void => {
        while (coming.length < PIECES_AT_ONCE && next < total) {
          const piece = call('machines.download.piece', [remote, next]) as Promise<DownPiece>;
          // One that fails is heard when its turn comes (or not at all, after an earlier one failed).
          piece.catch(() => undefined);
          coming.push(piece);
          next += step;
        }
      };
      for (let off = 0, got = first; ; ) {
        total = got.total;
        askAhead();
        const bytes = Buffer.from(got.b64, 'base64');
        await saving(fs.appendFile(tmp, bytes, { mode: 0o600 }));
        off += bytes.length;
        say(off, got.total);
        if (got.eof || off >= got.total) break;
        const piece = coming.shift();
        // Short in the middle: the file changed under the copy.
        if (bytes.length !== step || !piece) throw new Error('The copy stopped moving; try again');
        got = await piece;
      }
      await saving(fs.rename(tmp, to));
      const now = this.now() / 1000;
      // The time it had when the fetch began: one that changed meanwhile is fetched again next time.
      await fs.utimes(to, now, first.mtime !== undefined ? first.mtime / 1000 : now);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
  }

  /** Everything kept for a computer goes (it was forgotten). */
  async clear(machine: string): Promise<void> {
    const folder = path.join(this.opts.dir, folderOf(machine));
    for (const k of this.checked.keys()) if (k.startsWith(folder + path.sep)) this.checked.delete(k);
    await fs.rm(folder, { recursive: true, force: true });
  }

  /** The cap kept, after a copy came in (one trim at a time). */
  private trimSoon(): void {
    this.trimming ??= this.trim()
      .catch((err: unknown) => this.opts.log?.(`machines: copies: ${errorText(err)}`))
      .finally(() => (this.trimming = undefined));
  }

  /** Over the cap: the least used copies go until it fits. */
  async trim(): Promise<void> {
    const cap = this.opts.maxBytes ?? COPIES_BYTES;
    const files: Array<{ file: string; bytes: number; used: number }> = [];
    const walk = async (dir: string): Promise<void> => {
      for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.isFile()) {
          const st = await fs.stat(p).catch(() => undefined);
          if (st) files.push({ file: p, bytes: st.size, used: st.atimeMs });
        }
      }
    };
    await walk(this.opts.dir);
    let total = files.reduce((n, f) => n + f.bytes, 0);
    for (const f of [...files].sort((a, b) => a.used - b.used)) {
      if (total <= cap) break;
      if (this.inFlight.has(f.file)) continue;
      await fs.rm(f.file, { force: true });
      this.checked.delete(f.file);
      total -= f.bytes;
    }
  }
}
