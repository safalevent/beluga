import { type Debugger, Session } from 'node:inspector';
import { parentPort, workerData } from 'node:worker_threads';

/**
 * Watches the main thread's heartbeat from outside. When it stops, this asks V8 where the main thread is:
 * inside this process, with no inspector port opened. The main thread waits a few milliseconds for it.
 */

export interface StallWatchData {
  /** Counts up with each heartbeat of the main thread. */
  readonly beats: SharedArrayBuffer;
  /** Counts the milliseconds this worker ran (awake-clock.ts): it stops while the computer sleeps. */
  readonly awake: SharedArrayBuffer;
  /** Look at the stack once no heartbeat came for this long. */
  readonly afterMs: number;
}

export interface Frame {
  readonly name: string;
  readonly url: string;
  readonly line: number;
}

const { beats, awake, afterMs } = workerData as StallWatchData;
const beat = new Int32Array(beats);
const ran = new Int32Array(awake);
/** A tick later than this slept through the rest. */
const MOST_MS = 1000;
let ticked = performance.now();
let last = -1;
let since = performance.now();
let looked = false;

function look(): void {
  const session = new Session();
  const urls = new Map<string, string>();
  try {
    session.connectToMainThread();
    session.on('Debugger.scriptParsed', (m) => urls.set(m.params.scriptId, m.params.url));
    session.on('Debugger.paused', (m) => {
      const frames = m.params.callFrames.map((f: Debugger.CallFrame): Frame => ({ name: f.functionName, url: urls.get(f.location.scriptId) ?? '', line: f.location.lineNumber + 1 }));
      // First let it go on, then talk about it.
      session.disconnect();
      parentPort?.postMessage(frames);
    });
    session.post('Debugger.enable');
    session.post('Debugger.pause');
  } catch {
    // No stack this time: what was timed still names the cause.
    session.disconnect();
  }
}

setInterval(() => {
  const at = performance.now();
  Atomics.add(ran, 0, Math.round(Math.min(at - ticked, MOST_MS)));
  ticked = at;
  const now = Atomics.load(beat, 0);
  if (now !== last) {
    last = now;
    since = performance.now();
    looked = false;
  } else if (!looked && performance.now() - since >= afterMs) {
    looked = true;
    look();
  }
}, 50);
