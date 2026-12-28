import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setAwakeClock } from '../core/awake-clock.js';
import { startWorkerFile } from '../core/worker-file.js';
import type { Frame, StallWatchData } from './stall-worker.js';

/**
 * What held the main thread up. Two views of it, as neither is enough alone:
 * - process starts and synchronous calls are timed, as V8 can't stop the thread inside them;
 * - a worker (stall-worker.ts) takes the main thread's stack once its heartbeat stops, for JavaScript.
 * Only names, places in the code and times are kept: never arguments, paths or contents.
 */

/** A block this long gets an entry in the black box that names it. */
export const STALL_MS = 500;
/** How long the worker's answer may take to arrive once the main thread runs again. */
const STACK_GRACE_MS = 250;

export interface Stall {
  readonly ms: number;
  readonly cause: string;
}

/** A call that blocked: `start` for a process start (its name is the program's), else a synchronous one. */
export interface BlockingCall {
  readonly name: string;
  readonly ms: number;
  readonly start: boolean;
}

type Fn = (this: unknown, ...args: never[]) => unknown;

const listeners = new Set<(call: BlockingCall) => void>();
let restore: (() => void) | undefined;

/** The program's name alone: a shell's command line can hold anything. */
const program = (file: unknown): string => (typeof file === 'string' && file ? path.basename(file).replace(/\.exe$/i, '') : 'a program');

function patchCalls(): () => void {
  const undo: (() => void)[] = [];
  // Only the outermost: execFileSync and rmSync run others inside.
  let depth = 0;
  const wrap = (owner: object, key: string, start: boolean, nameOf: (args: readonly unknown[]) => string): void => {
    const target = owner as Record<string, Fn>;
    const original = target[key];
    if (typeof original !== 'function') return;
    const timed = function (this: unknown, ...args: never[]): unknown {
      if (depth) return original.apply(this, args);
      depth++;
      const from = performance.now();
      try {
        return original.apply(this, args);
      } finally {
        depth--;
        const call = { name: nameOf(args), ms: performance.now() - from, start };
        for (const tell of listeners) tell(call);
      }
    };
    target[key] = Object.assign(timed, original);
    // realpathSync.native: a function of its own.
    const native = (original as unknown as { native?: Fn }).native;
    if (native) {
      wrap(timed, 'native', start, nameOf);
    }
    undo.push(() => {
      if (target[key] === timed) target[key] = original;
    });
  };
  wrap(childProcess.ChildProcess.prototype, 'spawn', true, (args) => program((args[0] as { file?: unknown } | undefined)?.file));
  for (const key of ['spawnSync', 'execFileSync']) {
    wrap(childProcess, key, true, (args) => (args.some((a) => (a as { shell?: unknown } | undefined)?.shell) ? 'a shell' : program(args[0])));
  }
  wrap(childProcess, 'execSync', true, () => 'a shell');
  for (const key of Object.keys(fs)) if (key.endsWith('Sync')) wrap(fs, key, false, () => `fs.${key}`);
  syncBuiltinESMExports();
  return () => {
    for (const back of undo) back();
    syncBuiltinESMExports();
  };
}

/** Hear of every process start and synchronous file call on this thread; returns a stop. */
export function onBlockingCall(tell: (call: BlockingCall) => void): () => void {
  listeners.add(tell);
  restore ??= patchCalls();
  return () => {
    listeners.delete(tell);
    if (listeners.size) return;
    restore?.();
    restore = undefined;
  };
}

const place = (f: Frame): string => {
  const file = f.url.startsWith('file:') ? path.basename(fileURLToPath(f.url)) : f.url;
  return `${f.name || 'a function'} (${file}:${f.line})`;
};

/** The function that ran, and the engine's own one that called it. */
function where(frames: readonly Frame[]): string {
  const ours = frames.filter((f) => f.url && !f.url.startsWith('node:') && !/\/daemon\/stall\.[jt]s$/.test(f.url));
  const [top] = ours;
  if (!top) return '';
  // A helper everybody calls (realOf, writeJson) says little without who called it.
  const caller = top.url.includes('/node_modules/') ? ours.find((f) => !f.url.includes('/node_modules/')) : ours.find((f) => f.name !== top.name || f.url !== top.url);
  return caller ? `${place(top)} from ${place(caller)}` : place(top);
}

/** The timed calls of one heartbeat, summed by what they were. */
export type CallSums = ReadonlyMap<string, { readonly n: number; readonly ms: number }>;

/** What blocked for `ms`, in words. */
export function causeOf(ms: number, calls: CallSums, frames: readonly Frame[]): string {
  const [worst] = [...calls].sort((a, b) => b[1].ms - a[1].ms);
  const timed = [...calls.values()].reduce((all, c) => all + c.ms, 0);
  const at = where(frames);
  // The stack counts only when the timed calls don't explain it: taken after one, it can already be elsewhere.
  if (worst && timed >= ms / 2) return `${worst[0]}${worst[1].n > 1 ? ` ×${worst[1].n}` : ''} (${Math.round(worst[1].ms)} ms)${at ? `, near ${at}` : ''}`;
  return at || 'unknown (no JavaScript was running)';
}

export interface StallWatch {
  /** The main thread is alive; call it on every heartbeat, with how long the last one took to come. */
  beat(gapMs: number): void;
  stop(): void;
}

/** Name each block of `atMs` or more. The caller keeps the heartbeat (lag.ts). */
export function watchStalls(onStall: (stall: Stall) => void, atMs = STALL_MS): StallWatch {
  const beats = new Int32Array(new SharedArrayBuffer(4));
  const awake = new Int32Array(new SharedArrayBuffer(4));
  let calls = new Map<string, { n: number; ms: number }>();
  let stack: { readonly at: number; readonly frames: readonly Frame[] } | undefined;
  const stopCalls = onBlockingCall((call) => {
    const name = call.start ? `starting ${call.name}` : call.name;
    const sum = calls.get(name);
    if (!sum) calls.set(name, { n: 1, ms: call.ms });
    else {
      sum.n++;
      sum.ms += call.ms;
    }
  });
  const worker = startWorkerFile(import.meta.url, 'stall-worker', { workerData: { beats: beats.buffer as SharedArrayBuffer, awake: awake.buffer as SharedArrayBuffer, afterMs: atMs / 2 } satisfies StallWatchData });
  worker.on('message', (frames: readonly Frame[]) => (stack = { at: performance.now(), frames }));
  worker.once('online', () => setAwakeClock(() => Atomics.load(awake, 0)));
  // Without it JavaScript goes unnamed, and a late timer counts as sleep.
  worker.on('error', () => setAwakeClock(undefined));
  worker.unref();
  return {
    beat(gapMs) {
      Atomics.add(beats, 0, 1);
      const during = calls;
      if (during.size) calls = new Map();
      if (gapMs < atMs) return;
      const from = performance.now() - gapMs;
      setTimeout(() => onStall({ ms: Math.round(gapMs), cause: causeOf(gapMs, during, stack && stack.at >= from ? stack.frames : []) }), STACK_GRACE_MS).unref();
    },
    stop() {
      stopCalls();
      setAwakeClock(undefined);
      void worker.terminate();
    },
  };
}
