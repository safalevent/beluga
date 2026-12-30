import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import type * as EngineModule from '../shared/tinyasr-engine.js';
import type { TinyAsrEngine, TinyAsrPart, TinyAsrSaid } from '../shared/tinyasr-engine.js';

/**
 * TinyASR on a thread of its own (tinyasr.ts starts it): speech in, words out, one recording at a time. The
 * rules are in src/shared/tinyasr-engine.ts; here are the files, checked against their hashes, and the WAVs.
 */

/** A model file on disk: gzipped, as it came. */
export interface TinyAsrFile {
  readonly path: string;
  readonly sha256: string;
}

export interface TinyAsrWorkerData {
  /** native/tinyasr */
  readonly engine: string;
  readonly vad: TinyAsrFile;
  readonly lid: TinyAsrFile;
  /** Language → its recognizer. */
  readonly languages: Readonly<Record<string, TinyAsrFile>>;
}

export type TinyAsrAsk =
  /** Have what this language needs loaded. */
  | { readonly id: number; readonly do: 'load'; readonly language: string }
  /** A 16 kHz mono 16-bit WAV. `hint`: the language expected, for when 'auto' has little to go by. */
  | { readonly id: number; readonly do: 'write'; readonly wav: string; readonly language: string; readonly hint?: string };

export type TinyAsrAnswer = { readonly id: number } & ({ readonly said: TinyAsrSaid } | { readonly loaded: true } | { readonly error: string; /** This file isn't what it should be. */ readonly damaged?: string; /** It can't go on: the next words need a new thread. */ readonly fatal?: boolean });

const RATE = 16_000;
const data = workerData as TinyAsrWorkerData;

class Damaged extends Error {
  readonly file: string;

  constructor(file: string) {
    super('A file of the voice model is damaged');
    this.file = file;
  }
}

function modelFile(f: TinyAsrFile): Uint8Array {
  const packed = readFileSync(f.path);
  if (createHash('sha256').update(packed).digest('hex') !== f.sha256) throw new Damaged(f.path);
  return gunzipSync(packed);
}
const part = (what: TinyAsrPart): Uint8Array => modelFile(what === 'speech' ? data.vad : what === 'language' ? data.lid : data.languages[what]!);

/** A WAV's samples: 16 kHz, one channel, 16 bits, which is what both microphones here record. */
function samplesOf(wav: Buffer): Float32Array {
  const no = new Error('That isn’t a recording Beluga can read');
  if (wav.length < 12 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') throw no;
  let right = false;
  for (let at = 12; at + 8 <= wav.length; ) {
    const name = wav.toString('latin1', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const from = at + 8;
    if (name === 'fmt ' && from + 16 <= wav.length) right = wav.readUInt16LE(from) === 1 && wav.readUInt16LE(from + 2) === 1 && wav.readUInt32LE(from + 4) === RATE && wav.readUInt16LE(from + 14) === 16;
    if (name === 'data') {
      if (!right) throw no;
      const n = Math.floor(Math.min(size, wav.length - from) / 2);
      return Float32Array.from({ length: n }, (_, i) => wav.readInt16LE(from + i * 2) / 32_768);
    }
    at = from + size + (size % 2);
  }
  throw no;
}

async function start(): Promise<TinyAsrEngine> {
  // Run from source, Node strips this file's types but doesn't turn .js into .ts (worker-file.ts).
  const its = (await import(new URL(`../shared/tinyasr-engine${path.extname(import.meta.url)}`, import.meta.url).href)) as typeof EngineModule;
  const wasm = (name: string): Uint8Array => readFileSync(path.join(data.engine, name));
  return its.TinyAsrEngine.start({ fast: wasm('tinyasr-relaxed.wasm'), plain: () => wasm('tinyasr.wasm') }, Object.keys(data.languages), part);
}
let engine: Promise<TinyAsrEngine> | undefined;

async function answer(m: TinyAsrAsk): Promise<TinyAsrAnswer> {
  const its = await (engine ??= start().catch((e: unknown) => {
    engine = undefined;
    throw e;
  }));
  if (m.do === 'load') {
    await its.load(m.language);
    return { id: m.id, loaded: true };
  }
  return { id: m.id, said: await its.write(samplesOf(readFileSync(m.wav)), m.language, m.hint) };
}

const failed = (m: TinyAsrAsk, e: unknown): TinyAsrAnswer => ({
  id: m.id,
  error: e instanceof Error ? e.message : String(e),
  ...(e instanceof Damaged ? { damaged: e.file } : {}),
  // A trap leaves the engine's memory in the middle of something.
  ...(e instanceof WebAssembly.RuntimeError ? { fatal: true } : {}),
});

/** One at a time: they share the engine's memory. */
let turn: Promise<void> = Promise.resolve();
parentPort!.on('message', (m: TinyAsrAsk) => {
  turn = turn.then(async () => parentPort!.postMessage(await answer(m).catch((e: unknown) => failed(m, e))));
});
