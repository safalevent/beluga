import { readdirSync, lstatSync, rmdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';

/** The thread that deletes big folders for remove-tree.ts: with sync calls, so it takes none of Node's 4 file threads. */

export interface RemoveAsk {
  readonly id: number;
  readonly dir: string;
  /** Rest between files, so the disk has room for everything else. */
  readonly paced: boolean;
}

export interface RemoveDone {
  readonly id: number;
  readonly error?: { readonly message: string; readonly code?: string };
}

/** Works at most this long before it rests. */
const WORK_MS = 20;
/** Then rests this many times as long. On an NVMe disk under Windows, with 25,000 files: with no rest a small write waited 1 to 5 s in nearly every delete; at 1, once 5 s; at 3, mostly under 0.4 s (seconds are rare, not gone). */
const REST = 3;
/** Windows holds a file for a moment (Defender, the indexer): tried again this often, a little later each time. */
const RETRIES = 3;
const RETRY_MS = 100;
const HELD = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

const never = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms: number): void => void Atomics.wait(never, 0, 0, ms);
const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? '';

function tryHard(remove: () => void): void {
  for (let n = 1; ; n++) {
    try {
      return remove();
    } catch (err) {
      if (codeOf(err) === 'ENOENT') return;
      if (n > RETRIES || !HELD.has(codeOf(err))) throw err;
      sleep(n * RETRY_MS);
    }
  }
}

/** Everything that can go goes; the first thing that couldn't is thrown at the end. A link or a junction goes itself, never what it leads to. */
function removeTree(top: string, paced: boolean): void {
  let failed: { readonly err: unknown } | undefined;
  let from = performance.now();
  const step = (remove: () => void): void => {
    try {
      tryHard(remove);
    } catch (err) {
      failed ??= { err };
    }
    const worked = performance.now() - from;
    if (!paced || worked < WORK_MS) return;
    sleep(worked * REST);
    from = performance.now();
  };
  const empty = (dir: string): void => {
    let entries: ReturnType<typeof list> = [];
    step(() => (entries = list(dir)));
    for (const e of entries) {
      const at = path.join(dir, e.name);
      if (!e.isDirectory()) step(() => unlinkSync(at));
      else {
        empty(at);
        // Something in it stayed: so does it.
        if (!failed) step(() => rmdirSync(at));
        else tryQuietly(() => rmdirSync(at));
      }
    }
  };
  const st = lstatSync(top, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isDirectory()) {
    empty(top);
    if (!failed) step(() => rmdirSync(top));
  } else step(() => unlinkSync(top));
  if (failed) throw failed.err;
}

const list = (dir: string) => readdirSync(dir, { withFileTypes: true });

function tryQuietly(remove: () => void): void {
  try {
    remove();
  } catch {
    // Not empty: the error that kept it is already noted.
  }
}

parentPort!.on('message', ({ id, dir, paced }: RemoveAsk) => {
  let error: RemoveDone['error'];
  try {
    removeTree(dir, paced);
  } catch (err) {
    error = { message: (err as Error).message, code: codeOf(err) };
  }
  parentPort!.postMessage({ id, ...(error ? { error } : {}) } satisfies RemoveDone);
});
