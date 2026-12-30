import type { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { TinyAsrSaid } from '../shared/tinyasr-engine.js';
import type { TinyAsrAnswer, TinyAsrAsk, TinyAsrWorkerData } from './tinyasr-worker.js';
import { startWorkerFile } from './worker-file.js';

export type { TinyAsrSaid } from '../shared/tinyasr-engine.js';
export type TinyAsrFiles = Omit<TinyAsrWorkerData, 'engine'>;

/** The recognizer itself: beside dist/ in a built Beluga, as in the source. */
const ENGINE = fileURLToPath(new URL('../../native/tinyasr/', import.meta.url));

/** It writes down many times faster than people speak: longer than this and it hangs. */
const LIMIT_MS = 3 * 60_000;

/** A file on disk isn't the one it was when it came. */
export class DamagedModel extends Error {
  constructor(readonly file: string) {
    super('A file of the voice model is damaged');
  }
}

type Unnumbered = TinyAsrAsk extends infer A ? (A extends TinyAsrAsk ? Omit<A, 'id'> : never) : never;
interface Waiting {
  resolve(a: TinyAsrAnswer): void;
  reject(e: Error): void;
  readonly timer: NodeJS.Timeout;
}

/**
 * TinyASR's thread: started by the first question, and ended by `close`, which is also how its
 * memory (about 200 MB) is given back. One that stops by itself is started again by the next question.
 */
export class TinyAsr {
  private worker: Worker | undefined;
  private last = 0;
  private readonly waiting = new Map<number, Waiting>();

  constructor(private readonly files: () => TinyAsrFiles) {}

  async load(language: string): Promise<void> {
    await this.ask({ do: 'load', language });
  }

  async write(wav: string, language: string, hint?: string): Promise<TinyAsrSaid> {
    const a = await this.ask({ do: 'write', wav, language, ...(hint ? { hint } : {}) });
    if (!('said' in a)) throw new Error('The voice model gave no answer');
    return a.said;
  }

  async close(): Promise<void> {
    const w = this.worker;
    this.gone(w, new Error('The voice model was closed'));
    await w?.terminate();
  }

  private start(): Worker {
    const w = startWorkerFile(import.meta.url, 'tinyasr-worker', { workerData: { engine: ENGINE, ...this.files() } satisfies TinyAsrWorkerData });
    let why = new Error('The voice model stopped');
    w.on('message', (a: TinyAsrAnswer) => {
      this.answered(a);
      if (!('error' in a) || !a.fatal) return;
      this.gone(w, new Error(a.error));
      void w.terminate();
    });
    w.on('error', (e: Error) => (why = e));
    w.on('exit', () => this.gone(w, why));
    // It never keeps Beluga running by itself.
    w.unref();
    return w;
  }

  private ask(m: Unnumbered): Promise<TinyAsrAnswer> {
    const w = (this.worker ??= this.start());
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.gone(w, new Error('The voice model took too long'));
        void w.terminate();
      }, LIMIT_MS);
      this.waiting.set(id, { resolve, reject, timer });
      w.postMessage({ ...m, id } as TinyAsrAsk);
    });
  }

  private answered(a: TinyAsrAnswer): void {
    const w = this.waiting.get(a.id);
    if (!w) return;
    this.waiting.delete(a.id);
    clearTimeout(w.timer);
    if ('error' in a) w.reject(a.damaged ? new DamagedModel(a.damaged) : new Error(a.error));
    else w.resolve(a);
  }

  private gone(worker: Worker | undefined, why: Error): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    const left = [...this.waiting.values()];
    this.waiting.clear();
    for (const w of left) {
      clearTimeout(w.timer);
      w.reject(why);
    }
  }
}
