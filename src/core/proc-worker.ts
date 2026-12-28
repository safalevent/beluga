import { type ChildProcess, type ExecFileException, type Serializable, execFile, spawn } from 'node:child_process';
import { parentPort, threadId, workerData } from 'node:worker_threads';

/** The thread that starts processes for proc.ts: CreateProcess holds this one up, not the engine's. */

export interface ProcWorkerData {
  readonly starting: SharedArrayBuffer;
}

export interface StartOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly timeout?: number;
  readonly maxBuffer?: number;
  readonly killSignal?: NodeJS.Signals | number;
  readonly shell?: boolean | string;
  readonly detached?: boolean;
  readonly windowsHide?: boolean;
  readonly windowsVerbatimArguments?: boolean;
  readonly argv0?: string;
  readonly stdio?: 'pipe' | 'ignore' | 'inherit' | ('pipe' | 'ignore' | 'inherit' | 'ipc' | number | null | undefined)[];
}

export type Out = 'stdout' | 'stderr';

interface Start {
  readonly op: 'exec' | 'spawn';
  readonly id: number;
  readonly file: string;
  readonly args: readonly string[];
  readonly options: StartOptions;
  /** It has an abort signal: an `abort` may come. */
  readonly aborts: boolean;
}

/** What the engine's thread asks. `exec` answers once, with all of the output; `spawn` streams it. */
export type Ask =
  | Start
  | { readonly op: 'write'; readonly id: number; readonly chunk: Uint8Array }
  | { readonly op: 'end'; readonly id: number }
  | { readonly op: 'kill'; readonly id: number; readonly signal?: NodeJS.Signals | number }
  | { readonly op: 'abort'; readonly id: number }
  /** Someone reads an `exec`'s output as it comes: from now on it is sent too, first what came before. */
  | { readonly op: 'live'; readonly id: number; readonly from: Out }
  /** End it and everything it started; whatever is asked of it after that waits. */
  | { readonly op: 'tree'; readonly id: number }
  | { readonly op: 'send'; readonly id: number; readonly message: unknown }
  /** So many bytes were read there: more may come. */
  | { readonly op: 'read'; readonly id: number; readonly from: Out; readonly bytes: number }
  | { readonly op: 'close'; readonly id: number; readonly from: Out | 'stdin' };

/** An error's own fields (code, errno, syscall, path, killed…), which a copy between threads drops. */
export interface SentError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export type Tell =
  | { readonly on: 'spawn'; readonly id: number; readonly pid: number }
  | { readonly on: 'done'; readonly id: number; readonly error?: SentError; readonly stdout: Uint8Array; readonly stderr: Uint8Array }
  | { readonly on: 'data'; readonly id: number; readonly from: Out; readonly chunk: Uint8Array }
  | { readonly on: 'eof'; readonly id: number; readonly from: Out }
  | { readonly on: 'wrote'; readonly id: number; readonly error?: SentError }
  | { readonly on: 'ended'; readonly id: number }
  | { readonly on: 'stdin-error' | 'error'; readonly id: number; readonly error: SentError }
  | { readonly on: 'out-error'; readonly id: number; readonly from: Out; readonly error: SentError }
  | { readonly on: 'message'; readonly id: number; readonly message: unknown }
  | { readonly on: 'exit'; readonly id: number; readonly code: number | null; readonly signal: NodeJS.Signals | null }
  /** It never started, or it and its pipes are closed: nothing more comes for this id. */
  | { readonly on: 'gone'; readonly id: number };

/** How much of a stream may be on its way to the engine unread, before its program has to wait. */
const WINDOW = 1024 * 1024;

interface Held {
  child?: ChildProcess;
  readonly abort?: AbortController;
  /** Its tree is being ended: over once taskkill is. */
  ending?: Promise<void>;
  readonly unread: Record<Out, number>;
  /** An `exec`'s output so far, until someone reads it live. */
  readonly early?: Partial<Record<Out, Buffer[]>>;
}

const port = parentPort!;
/** The id of the thread that is starting a program; 0: none is. */
const starting = new Int32Array((workerData as ProcWorkerData).starting);

/**
 * One start at a time, over all of these threads. A program gets every handle that can be inherited at
 * the moment it starts: started beside a command, it would keep that command's output open, and the
 * command would seem to run until that program ends.
 */
function alone<T>(start: () => T): T {
  for (let by; (by = Atomics.compareExchange(starting, 0, 0, threadId)) !== 0; ) Atomics.wait(starting, 0, by);
  try {
    return start();
  } finally {
    Atomics.store(starting, 0, 0);
    Atomics.notify(starting, 0, 1);
  }
}

const held = new Map<number, Held>();

const tell = (t: Tell, move: Uint8Array[] = []): void => port.postMessage(t, move.map((m) => m.buffer as ArrayBuffer));
/** Its bytes alone: a Buffer is often a view on a bigger one, and all of that would be copied. */
const bytes = (b: Uint8Array): Uint8Array => new Uint8Array(b);

const sent = (err: Error): SentError => {
  const { stdout: _out, stderr: _err, ...fields } = { ...err } as Record<string, unknown>;
  return { name: err.name, message: err.message, ...(err.stack ? { stack: err.stack } : {}), fields };
};

function tellData(id: number, from: Out, data: Buffer): void {
  const chunk = bytes(data);
  tell({ on: 'data', id, from, chunk }, [chunk]);
}

/** Unheard, one program's broken pipe would end this thread, and every other program on it. */
function watchPipes(id: number, child: ChildProcess): void {
  child.stdin?.on('error', (err) => tell({ on: 'stdin-error', id, error: sent(err) }));
  for (const from of ['stdout', 'stderr'] as const) child[from]?.on('error', (err) => tell({ on: 'out-error', id, from, error: sent(err) }));
}

function exec(id: number, h: Held, file: string, args: readonly string[], options: StartOptions): void {
  const child = execFile(file, [...args], { ...options, encoding: 'buffer', ...(h.abort ? { signal: h.abort.signal } : {}) }, (error: ExecFileException | null, stdout: Buffer, stderr: Buffer) => {
    held.delete(id);
    const [o, e] = [bytes(stdout), bytes(stderr)];
    tell({ on: 'done', id, stdout: o, stderr: e, ...(error ? { error: sent(error) } : {}) }, [o, e]);
  });
  h.child = child;
  watchPipes(id, child);
  for (const from of ['stdout', 'stderr'] as const) {
    child[from]?.on('data', (data: Buffer) => {
      const early = h.early?.[from];
      if (early) early.push(data);
      else tellData(id, from, data);
    });
  }
  child.once('spawn', () => tell({ on: 'spawn', id, pid: child.pid! }));
  child.once('exit', (code, signal) => tell({ on: 'exit', id, code, signal }));
}

function start(id: number, h: Held, file: string, args: readonly string[], options: StartOptions): void {
  const child = spawn(file, [...args], { ...options, ...(h.abort ? { signal: h.abort.signal } : {}) } as Parameters<typeof spawn>[2]);
  h.child = child;
  watchPipes(id, child);
  for (const from of ['stdout', 'stderr'] as const) {
    const stream = child[from];
    stream?.on('data', (data: Buffer) => {
      h.unread[from] += data.length;
      if (h.unread[from] > WINDOW) stream.pause();
      tellData(id, from, data);
    });
    stream?.once('close', () => tell({ on: 'eof', id, from }));
  }
  child.on('message', (message) => tell({ on: 'message', id, message }));
  child.once('spawn', () => tell({ on: 'spawn', id, pid: child.pid! }));
  child.on('error', (err) => {
    tell({ on: 'error', id, error: sent(err) });
    if (child.pid === undefined) gone(id);
  });
  child.once('exit', (code, signal) => tell({ on: 'exit', id, code, signal }));
  child.once('close', () => gone(id));
}

function gone(id: number): void {
  if (held.delete(id)) tell({ on: 'gone', id });
}

const isStart = (ask: Ask): ask is Start => ask.op === 'exec' || ask.op === 'spawn';

/** taskkill reads the tree from the living process, so nothing may end that one first: its shells would be orphans (B22-83). */
function endTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((done) => {
    alone(() => execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, () => done()));
  });
}

function hear(ask: Ask): void {
  if (isStart(ask)) {
    const h: Held = { unread: { stdout: 0, stderr: 0 }, ...(ask.op === 'exec' ? { early: { stdout: [], stderr: [] } } : {}), ...(ask.aborts ? { abort: new AbortController() } : {}) };
    held.set(ask.id, h);
    try {
      alone(() => (ask.op === 'exec' ? exec : start)(ask.id, h, ask.file, ask.args, ask.options));
    } catch (err) {
      // What Node throws at the caller (a null byte in an argument), told as a failed start.
      const error = sent(err as Error);
      if (ask.op === 'exec') {
        held.delete(ask.id);
        tell({ on: 'done', id: ask.id, error, stdout: new Uint8Array(), stderr: new Uint8Array() });
      } else {
        tell({ on: 'error', id: ask.id, error });
        gone(ask.id);
      }
    }
    return;
  }
  const { id } = ask;
  const h = held.get(id);
  const child = h?.child;
  if (!h || !child) {
    // It ended while this was on its way.
    if (ask.op === 'write') tell({ on: 'wrote', id });
    else if (ask.op === 'end') tell({ on: 'ended', id });
    return;
  }
  if (h.ending && ask.op !== 'read' && ask.op !== 'tree') return void h.ending.then(() => hear(ask));
  if (ask.op === 'write') child.stdin?.write(ask.chunk, (err) => tell({ on: 'wrote', id, ...(err ? { error: sent(err) } : {}) }));
  else if (ask.op === 'end') child.stdin?.end(() => tell({ on: 'ended', id }));
  else if (ask.op === 'kill') child.kill(ask.signal);
  else if (ask.op === 'abort') h.abort?.abort();
  else if (ask.op === 'tree') {
    h.ending ??= endTree(child).finally(() => (h.ending = undefined));
  } else if (ask.op === 'send') child.send(ask.message as Serializable, (err) => err && tell({ on: 'error', id, error: sent(err) }));
  else if (ask.op === 'live') {
    const early = h.early?.[ask.from] ?? [];
    delete h.early?.[ask.from];
    for (const data of early) tellData(id, ask.from, data);
  } else if (ask.op === 'close') child[ask.from]?.destroy();
  else if (!h.early) {
    h.unread[ask.from] -= ask.bytes;
    if (h.unread[ask.from] <= WINDOW / 2) child[ask.from]?.resume();
  }
}

port.on('message', (ask: Ask) => {
  try {
    hear(ask);
  } catch (err) {
    // What Node throws at the caller (a signal it doesn't know): that program's error alone.
    tell({ on: 'error', id: ask.id, error: sent(err as Error) });
  }
});
