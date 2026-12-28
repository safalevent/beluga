import childProcess, { type ChildProcess, type ExecFileException, type ExecFileOptions, type ForkOptions, type SpawnOptions, execFile as nodeExecFile, fork as nodeFork, spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';
import type { Worker } from 'node:worker_threads';
import type { Ask, Out, ProcWorkerData, SentError, StartOptions, Tell } from './proc-worker.js';
import { startWorkerFile } from './worker-file.js';

/**
 * How the engine starts processes: `execFile` and `spawn` with the shape of Node's own.
 *
 * On Windows, CreateProcess blocks the thread that calls it: about 15 ms for git, and seconds for a
 * program Windows checks first. So there a worker (proc-worker.ts) starts them and passes their streams
 * on. macOS and Linux start them directly, as that costs them next to nothing.
 *
 * One difference: on Windows `child.pid` is only there from the 'spawn' event on.
 */

type Child = {
  heard(t: Tell): void;
  /** The worker stopped: this command ends in an error, and is never run again. */
  lost(err: Error): void;
};

/** Threads for streamed processes. Each blocks while it starts one, so an agent's stream isn't held up by another's start. */
const STREAM_LANES = 4;

/** Which thread is starting a program (proc-worker.ts `alone`). */
const starting = new Int32Array(new SharedArrayBuffer(4));
/** This thread, in `starting`: its own id is 0. */
const HERE = -1;
/** A thread that stopped while it started a program is only cleared once this thread goes on. */
const TURN_MS = 5_000;

/**
 * What this thread still starts itself (a package, a question that must be answered at once) takes its turn
 * with those threads. Else a program they start at that moment keeps its output open, and a call that waits
 * for it, like execFileSync, never returns.
 */
let takesTurns = false;
function takeTurnsHere(): void {
  if (takesTurns) return;
  takesTurns = true;
  const wrap = (owner: object, key: string): void => {
    const target = owner as Record<string, (this: unknown, ...args: never[]) => unknown>;
    const original = target[key]!;
    const inTurn = function (this: unknown, ...args: never[]): unknown {
      if (Atomics.load(starting, 0) === HERE) return original.apply(this, args);
      const until = performance.now() + TURN_MS;
      let mine = false;
      for (let left = TURN_MS; !mine && left > 0; left = until - performance.now()) {
        const by = Atomics.compareExchange(starting, 0, 0, HERE);
        mine = by === 0;
        if (!mine) Atomics.wait(starting, 0, by, left);
      }
      try {
        return original.apply(this, args);
      } finally {
        if (mine) {
          Atomics.store(starting, 0, 0);
          Atomics.notify(starting, 0, 1);
        }
      }
    };
    target[key] = Object.assign(inTurn, original);
  };
  wrap(childProcess.ChildProcess.prototype, 'spawn');
  for (const key of ['execFileSync', 'execSync', 'spawnSync']) wrap(childProcess, key);
  syncBuiltinESMExports();
}

class Lane {
  readonly running = new Map<number, Child>();
  private kept = 0;
  private readonly worker: Worker;

  constructor(onLost: (lane: Lane) => void) {
    takeTurnsHere();
    this.worker = startWorkerFile(import.meta.url, 'proc-worker', { workerData: { starting: starting.buffer as SharedArrayBuffer } satisfies ProcWorkerData });
    const thread = this.worker.threadId;
    let why = new Error('The thread that starts programs stopped');
    this.worker.on('message', (t: Tell) => this.running.get(t.id)?.heard(t));
    this.worker.on('error', (err: unknown) => (why = new Error(`The thread that starts programs stopped (${err instanceof Error ? err.message : String(err)})`)));
    this.worker.on('exit', () => {
      // It may have stopped while it was starting one: the others go on.
      if (Atomics.compareExchange(starting, 0, thread, 0) === thread) Atomics.notify(starting, 0);
      onLost(this);
      const children = [...this.running.values()];
      this.running.clear();
      for (const child of children) child.lost(why);
    });
    this.worker.unref();
  }

  ask(a: Ask, move: ArrayBuffer[] = []): void {
    this.worker.postMessage(a, move);
  }

  /** Like Node's own: a child keeps this process running until it ends, or until its unref. */
  keep(by: 1 | -1): void {
    this.kept += by;
    if (this.kept > 0) this.worker.ref();
    else this.worker.unref();
  }

  /** Tests: as if the thread crashed. */
  crash(): Promise<number> {
    return this.worker.terminate();
  }
}

let commands: Lane | undefined;
const streams: Lane[] = [];
let nextId = 0;

const forget = (lane: Lane): void => {
  if (commands === lane) commands = undefined;
  const i = streams.indexOf(lane);
  if (i >= 0) streams.splice(i, 1);
};

const commandLane = (): Lane => (commands ??= new Lane(forget));

function streamLane(): Lane {
  const [quiet] = [...streams].sort((a, b) => a.running.size - b.running.size);
  if (quiet && (!quiet.running.size || streams.length >= STREAM_LANES)) return quiet;
  const lane = new Lane(forget);
  streams.push(lane);
  return lane;
}

function revive(e: SentError): Error {
  const err = Object.assign(new Error(e.message), e.fields);
  if (e.name !== 'Error') Object.defineProperty(err, 'name', { value: e.name, configurable: true });
  if (e.stack) err.stack = e.stack;
  return err;
}

const text = (b: Uint8Array, encoding: string | null | undefined): string | Buffer => {
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  return encoding && encoding !== 'buffer' && Buffer.isEncoding(encoding) ? buf.toString(encoding) : encoding === undefined ? buf.toString('utf8') : buf;
};

/** The options a thread can be handed: named one by one, so a new one is a choice. */
function sendable(o: SpawnOptions & ExecFileOptions): StartOptions {
  const stdio = Array.isArray(o.stdio) ? o.stdio.map((s) => (s && typeof s === 'object' ? (s as { fd?: number }).fd : s)) : o.stdio;
  const all = {
    cwd: o.cwd === undefined ? undefined : typeof o.cwd === 'string' ? o.cwd : decodeURIComponent(o.cwd.pathname).replace(/^\/(?=[A-Za-z]:)/, ''),
    // Always said: a worker's own is a copy from when it started.
    env: Object.fromEntries(Object.entries(o.env ?? process.env).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])),
    timeout: o.timeout,
    maxBuffer: o.maxBuffer,
    killSignal: o.killSignal,
    shell: o.shell,
    detached: o.detached,
    windowsHide: o.windowsHide,
    windowsVerbatimArguments: o.windowsVerbatimArguments,
    argv0: o.argv0,
    stdio,
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as StartOptions;
}

class RemoteChild extends EventEmitter implements Child {
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly stdio: readonly (Readable | Writable | null)[];
  readonly spawnfile: string;
  readonly spawnargs: string[];
  connected = false;
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  private readonly id = ++nextId;
  private readonly unread: Record<Out, number> = { stdout: 0, stderr: 0 };
  private readonly live = new Set<Out>();
  private wrote: ((err?: Error | null) => void) | undefined;
  private ended: ((err?: Error | null) => void) | undefined;
  private kept = true;
  private over = false;
  private readonly offAbort: () => void;

  constructor(
    private readonly lane: Lane,
    op: 'exec' | 'spawn',
    file: string,
    args: readonly string[],
    options: SpawnOptions & ExecFileOptions,
    private readonly onDone?: (error: Error | null, stdout: Uint8Array, stderr: Uint8Array) => void,
  ) {
    super();
    this.spawnfile = file;
    this.spawnargs = [file, ...args];
    const start = sendable(options);
    const piped = (i: number): boolean => op === 'exec' || (Array.isArray(start.stdio) ? (start.stdio[i] ?? 'pipe') : (start.stdio ?? 'pipe')) === 'pipe';
    this.stdin = piped(0) ? this.input() : null;
    this.stdout = piped(1) ? this.output('stdout') : null;
    this.stderr = piped(2) ? this.output('stderr') : null;
    this.stdio = [this.stdin, this.stdout, this.stderr];
    if (op === 'exec') for (const from of ['stdout', 'stderr'] as const) this[from]?.on('newListener', (event) => this.readLive(from, event));
    this.connected = Array.isArray(start.stdio) && start.stdio.includes('ipc');
    const { signal } = options;
    lane.running.set(this.id, this);
    lane.keep(1);
    lane.ask({ op, id: this.id, file, args: args.map(String), options: start, aborts: !!signal });
    const abort = (): void => this.ask({ op: 'abort', id: this.id });
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    this.offAbort = () => signal?.removeEventListener('abort', abort);
  }

  private ask(a: Ask, move?: ArrayBuffer[]): void {
    if (!this.over) this.lane.ask(a, move);
  }

  /** An execFile's output comes at its end, unless someone reads it as it comes. */
  private readLive(from: Out, event: string | symbol): void {
    if (this.live.has(from) || (event !== 'data' && event !== 'readable')) return;
    this.live.add(from);
    this.ask({ op: 'live', id: this.id, from });
  }

  private input(): Writable {
    const send = (chunk: Uint8Array, done: (err?: Error | null) => void): void => {
      if (this.over) return done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' }));
      const own = new Uint8Array(chunk);
      this.wrote = done;
      this.ask({ op: 'write', id: this.id, chunk: own }, [own.buffer as ArrayBuffer]);
    };
    return new Writable({
      write: (chunk: Buffer, _encoding, done) => send(chunk, done),
      writev: (chunks, done) => send(Buffer.concat(chunks.map((c) => c.chunk as Buffer)), done),
      final: (done) => {
        if (this.over) return done();
        this.ended = done;
        this.ask({ op: 'end', id: this.id });
      },
      destroy: (err, done) => {
        if (!this.ended) this.ask({ op: 'close', id: this.id, from: 'stdin' });
        done(err);
      },
    });
  }

  private output(from: Out): Readable {
    return new Readable({
      read: () => {
        // What was held back while nobody read: the program may go on.
        const n = this.unread[from];
        this.unread[from] = 0;
        if (n) this.ask({ op: 'read', id: this.id, from, bytes: n });
      },
      destroy: (err, done) => {
        this.ask({ op: 'close', id: this.id, from });
        done(err);
      },
    });
  }

  heard(t: Tell): void {
    switch (t.on) {
      case 'spawn':
        this.pid = t.pid;
        this.emit('spawn');
        return;
      case 'data': {
        const stream = this[t.from];
        if (!stream || stream.destroyed) return;
        const n = t.chunk.byteLength;
        // First counted: push can ask for more at once, and that hands the count back.
        this.unread[t.from] += n;
        if (stream.push(Buffer.from(t.chunk.buffer, t.chunk.byteOffset, n)) && this.unread[t.from]) {
          this.ask({ op: 'read', id: this.id, from: t.from, bytes: this.unread[t.from] });
          this.unread[t.from] = 0;
        }
        return;
      }
      case 'eof':
        this[t.from]?.push(null);
        return;
      case 'wrote': {
        const done = this.wrote;
        this.wrote = undefined;
        done?.(t.error && revive(t.error));
        return;
      }
      case 'ended': {
        const done = this.ended;
        this.ended = undefined;
        done?.();
        return;
      }
      case 'stdin-error':
        this.wrote = undefined;
        this.stdin?.destroy(revive(t.error));
        return;
      case 'out-error':
        this[t.from]?.destroy(revive(t.error));
        return;
      case 'error':
        this.emit('error', revive(t.error));
        return;
      case 'message':
        this.emit('message', t.message);
        return;
      case 'exit':
        this.connected = false;
        this.exitCode = t.code;
        this.signalCode = t.signal;
        // As Node does: what is still written is refused, without an error nobody listens for.
        this.stdin?.destroy();
        if (!this.onDone) this.emit('exit', t.code, t.signal);
        return;
      case 'gone':
        this.finish();
        this.closeAfterStreams();
        return;
      case 'done': {
        const error = t.error ? revive(t.error) : null;
        this.finish();
        this.finishExec(error, t.stdout, t.stderr);
      }
    }
  }

  private finishExec(error: Error | null, stdout: Uint8Array, stderr: Uint8Array): void {
    this.stdin?.destroy();
    for (const from of ['stdout', 'stderr'] as const) {
      if (this.live.has(from)) this[from]?.push(null);
      else this[from]?.destroy();
    }
    this.onDone?.(error, stdout, stderr);
    if (error && this.pid === undefined && this.listenerCount('error')) this.emit('error', error);
    if (this.pid !== undefined) this.emit('exit', this.exitCode, this.signalCode);
    this.emit('close', this.exitCode, this.signalCode);
  }

  /** 'close' comes once all of the output was read, as Node's does. */
  private closeAfterStreams(): void {
    const open = [this.stdout, this.stderr].filter((s): s is Readable => !!s && !s.closed);
    let left = open.length;
    const close = (): void => void this.emit('close', this.exitCode, this.signalCode);
    if (!left) return close();
    for (const s of open) {
      s.once('close', () => --left || close());
      s.push(null);
      // Nobody reads it: let it run out.
      if (s.readableFlowing === null && !s.listenerCount('readable')) s.resume();
    }
  }

  private finish(): void {
    this.over = true;
    this.connected = false;
    this.offAbort();
    this.lane.running.delete(this.id);
    if (this.kept) this.lane.keep(-1);
    this.kept = false;
    this.wrote?.();
    this.ended?.();
    this.wrote = this.ended = undefined;
  }

  lost(err: Error): void {
    const ran = this.pid;
    this.finish();
    // Its pipes are gone with the thread; left running, it would go on beside whatever comes next.
    if (ran !== undefined && this.exitCode === null && this.signalCode === null) {
      try {
        process.kill(ran, 'SIGKILL');
      } catch {
        // It had ended.
      }
      this.signalCode = 'SIGKILL';
    }
    if (this.onDone) {
      this.finishExec(err, new Uint8Array(), new Uint8Array());
      return;
    }
    this.emit('error', err);
    if (ran !== undefined) this.emit('exit', this.exitCode, this.signalCode);
    this.closeAfterStreams();
  }

  send(message: unknown, done?: (err: Error | null) => void): boolean {
    const err = this.connected ? null : Object.assign(new Error('Channel closed'), { code: 'ERR_IPC_CHANNEL_CLOSED' });
    if (!err) this.ask({ op: 'send', id: this.id, message });
    if (done) queueMicrotask(() => done(err));
    else if (err) queueMicrotask(() => this.emit('error', err));
    return !err;
  }

  /** End it and everything it started, before anything asked of it after this. */
  endTree(): void {
    this.ask({ op: 'tree', id: this.id });
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    if (this.over || this.exitCode !== null || this.signalCode !== null) return false;
    this.ask({ op: 'kill', id: this.id, ...(signal === undefined ? {} : { signal }) });
    return (this.killed = true);
  }

  ref(): void {
    if (!this.over && !this.kept) this.lane.keep(1);
    if (!this.over) this.kept = true;
  }

  unref(): void {
    if (this.kept) this.lane.keep(-1);
    this.kept = false;
  }
}

type Callback = (error: ExecFileException | null, stdout: string | Buffer, stderr: string | Buffer) => void;

function remoteExecFile(file: string, ...rest: unknown[]): ChildProcess {
  const callback = rest.find((r) => typeof r === 'function') as Callback | undefined;
  const args = (Array.isArray(rest[0]) ? rest[0] : []) as string[];
  const options = (rest.find((r) => r && typeof r === 'object' && !Array.isArray(r)) ?? {}) as ExecFileOptions;
  const encoding = options.encoding as string | null | undefined;
  const child = new RemoteChild(commandLane(), 'exec', file, args, options, (error, out, err) => {
    const [stdout, stderr] = [text(out, encoding), text(err, encoding)];
    callback?.(error ? (Object.assign(error, { stdout, stderr }) as ExecFileException) : null, stdout, stderr);
  });
  const said = encoding === undefined ? 'utf8' : encoding;
  if (said && Buffer.isEncoding(said)) for (const s of [child.stdout, child.stderr]) s?.setEncoding(said);
  return child as unknown as ChildProcess;
}

const remotePromised = (file: string, ...rest: unknown[]): Promise<{ stdout: string | Buffer; stderr: string | Buffer }> =>
  new Promise((resolve, reject) => remoteExecFile(file, ...rest, ((error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr }))) satisfies Callback));

function remoteSpawn(file: string, ...rest: unknown[]): ChildProcess {
  const args = (Array.isArray(rest[0]) ? rest[0] : []) as string[];
  const options = (rest.find((r) => r && typeof r === 'object' && !Array.isArray(r)) ?? {}) as SpawnOptions;
  return new RemoteChild(streamLane(), 'spawn', file, args, options) as unknown as ChildProcess;
}

function remoteFork(file: string, args: readonly string[] = [], options: ForkOptions = {}): ChildProcess {
  return remoteSpawn(options.execPath ?? process.execPath, [...(options.execArgv ?? process.execArgv), file, ...args], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], ...options });
}

const remote = process.platform === 'win32';

/** Node's `execFile`, off the engine's thread on Windows. */
export const execFile = (remote ? Object.assign(remoteExecFile, { [promisify.custom]: remotePromised }) : nodeExecFile) as typeof nodeExecFile;

/** Node's `spawn`, off the engine's thread on Windows. */
export const spawn = (remote ? remoteSpawn : nodeSpawn) as typeof nodeSpawn;

/** Node's `fork`, off the engine's thread on Windows. */
export const fork = (remote ? remoteFork : nodeFork) as typeof nodeFork;

/**
 * Windows: end a child and everything it started. What is asked of the child after this (its input closed,
 * a kill) waits for it, as a parent that ends first leaves its shells running.
 */
export function endTree(child: Pick<ChildProcess, 'pid' | 'kill'>): void {
  if (child instanceof RemoteChild) child.endTree();
  else if (child.pid !== undefined) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, (err) => err && child.kill('SIGKILL'));
  else child.kill('SIGKILL');
}

/** Tests: stop the threads that start programs, as a crash would. */
export const crashProcThreads = async (): Promise<void> => void (await Promise.all([commands, ...streams].map((l) => l?.crash())));
