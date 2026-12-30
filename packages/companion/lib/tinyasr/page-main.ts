import { TinyAsrEngine, type TinyAsrPart } from '../../../../src/shared/tinyasr-engine';
import type { PageAnswer, PageAsk } from './messages';

/**
 * The page TinyASR runs in on the phone (scripts/bundle-tinyasr.mjs makes it into page.generated.ts): the same
 * engine and rules as on the computer. It reads the model's files beside it, and nothing from the network.
 */

declare const TINYASR_WASM: { readonly fast: string; readonly plain: string };
type Host = { ReactNativeWebView?: { postMessage(m: string): void }; __tinyasr?: (m: string) => void };
const host = window as unknown as Host;

const bytesOf = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const say = (a: PageAnswer): void => host.ReactNativeWebView?.postMessage(JSON.stringify(a));

/** A file beside this page (fetch can't read those). */
function beside(name: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', name);
    x.responseType = 'arraybuffer';
    // Status 0 is how a file: address answers.
    x.onload = () => ((x.response as ArrayBuffer | null)?.byteLength ? resolve(x.response as ArrayBuffer) : reject(new Error(`${name} is empty`)));
    x.onerror = () => reject(new Error(`${name} can’t be read`));
    x.send();
  });
}

function start(files: Readonly<Record<string, string>>): Promise<TinyAsrEngine> {
  const part = async (what: TinyAsrPart): Promise<Uint8Array> => {
    const packed = new Blob([await beside(files[what]!)]);
    return new Uint8Array(await new Response(packed.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  };
  const languages = Object.keys(files).filter((k) => k !== 'speech' && k !== 'language');
  return TinyAsrEngine.start({ fast: bytesOf(TINYASR_WASM.fast), plain: () => bytesOf(TINYASR_WASM.plain) }, languages, part);
}

let engine: Promise<TinyAsrEngine> | undefined;
async function answer(m: PageAsk): Promise<PageAnswer> {
  const its = await (engine ??= start(m.files).catch((e: unknown) => {
    engine = undefined;
    throw e;
  }));
  if (!m.pcm) {
    await its.load(m.language);
    return { id: m.id, loaded: true };
  }
  const b = bytesOf(m.pcm);
  const v = new DataView(b.buffer);
  const pcm = Float32Array.from({ length: b.length >> 1 }, (_, i) => v.getInt16(i * 2, true) / 32_768);
  return { id: m.id, said: await its.write(pcm, m.language, m.hint) };
}

/** One at a time: they share the engine's memory. */
let turn: Promise<void> = Promise.resolve();
host.__tinyasr = (raw) => {
  const m = JSON.parse(raw) as PageAsk;
  turn = turn.then(async () => say(await answer(m).catch((e: unknown): PageAnswer => ({ id: m.id, error: e instanceof Error ? e.message : String(e), ...(e instanceof WebAssembly.RuntimeError ? { fatal: true } : {}) }))));
};
say({ ready: true });
