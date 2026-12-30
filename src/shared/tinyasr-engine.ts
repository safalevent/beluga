/**
 * TinyASR's rules for a recording (which language it is, a second try, what it couldn't write down), around the
 * WebAssembly in native/tinyasr. The daemon runs it in a thread (src/core/tinyasr-worker.ts), the phone in a page of
 * its own (packages/companion/lib/tinyasr/page-main.ts): so no imports, no Node, and only types that Node can strip.
 */

/** What it asks for, unpacked: what finds the speech, what hears the language, or a language's recognizer. */
export type TinyAsrPart = 'speech' | 'language' | (string & {});

export interface TinyAsrSaid {
  readonly text: string;
  /** The language it was written down in, or (`missed: 'language'`) the one it sounds like. */
  readonly language?: string;
  /** Someone spoke, and it isn't written down: in a language it doesn't know, or it found no words. */
  readonly missed?: 'language' | 'words';
}

const RATE = 16_000;
/**
 * With this much speech (seconds), a share below `least` for all its languages together means another one. On clips
 * of people reading, at 3 s that refuses 3 of 417 in its own languages, and 271 of 282 in Spanish, Portuguese,
 * German and French. With less speech than the last, nothing says for sure that it's another.
 */
const ANOTHER_LANGUAGE = [
  { after: 5, least: 0.15 },
  { after: 3, least: 0.1 },
  { after: 2, least: 0.025 },
] as const;
/** With less speech than this (seconds), the language is easy to mistake: the one expected is taken, unless another is this many times likelier. */
const SHORT_S = 2;
const FAR_LIKELIER = 3;
/** Fewer words than this for each second of speech: it lost some, so it's tried another way. */
const WORDS_A_SECOND = 0.8;
/** Less speech than this and no words is a noise, not something you said. */
const SAID_S = 0.4;
/** What the live way is fed at a time. */
const LIVE_PIECE = RATE / 10;

interface Engine {
  readonly memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_clock(): number;
  tinyasr_load(asr: number, asrLength: number, vad: number, vadLength: number, error: number, errorLength: number): number;
  tinyasr_file_new(models: number, language: number, beam: number, error: number, errorLength: number): number;
  tinyasr_file_push(file: number, pcm: number, n: number): void;
  tinyasr_file_finish(file: number): void;
  tinyasr_file_next(file: number): number;
  tinyasr_file_free(file: number): void;
  tinyasr_session_new(models: number, language: number, clock: number, beam: number, lowCpu: number, error: number, errorLength: number): number;
  tinyasr_session_push(session: number, pcm: number, n: number): number;
  tinyasr_session_finish(session: number): number;
  tinyasr_session_free(session: number): void;
  tinylid_load(model: number, n: number): number;
  tinylid_set_vad(model: number, vad: number, n: number): number;
  tinylid_num_languages(model: number): number;
  tinylid_language(model: number, i: number): number;
  tinylid_speech(model: number, pcm: number, n: number, out: number): bigint;
  tinylid_predict(model: number, pcm: number, n: number, rate: number, exact: number, out: number): number;
}

interface Word {
  readonly text: string;
  /** No space before it. */
  readonly join?: boolean;
}
type LiveEvent = { readonly type: string; readonly words?: readonly Word[] };

const ERROR_LENGTH = 512;

export class TinyAsrEngine {
  private vad: Uint8Array | undefined;
  private lid: { readonly model: number; readonly codes: readonly string[] } | undefined;
  private readonly models = new Map<string, number>();
  private readonly x: Engine;
  private readonly known: readonly string[];
  private readonly part: (what: TinyAsrPart) => Uint8Array | Promise<Uint8Array>;
  private readonly error: number;

  /** `known`: the languages it may write down. `part`: a file of the model, unpacked, when it's first needed. */
  constructor(exports: WebAssembly.Exports, known: readonly string[], part: (what: TinyAsrPart) => Uint8Array | Promise<Uint8Array>) {
    this.x = exports as unknown as Engine;
    this.known = known;
    this.part = part;
    this.error = this.x.tinyasr_alloc(ERROR_LENGTH);
  }

  /** `fast` needs relaxed SIMD: not every Node or phone has it. */
  static async start(wasm: { readonly fast: Uint8Array; readonly plain: () => Uint8Array }, known: readonly string[], part: (what: TinyAsrPart) => Uint8Array | Promise<Uint8Array>): Promise<TinyAsrEngine> {
    const bytes = (WebAssembly.validate(wasm.fast as BufferSource) ? wasm.fast : wasm.plain()) as BufferSource;
    const { instance } = await WebAssembly.instantiate(bytes, { env: { now: () => performance.now() / 1000 } });
    return new TinyAsrEngine(instance.exports, known, part);
  }

  private bytes(b: Uint8Array): number {
    const p = this.x.tinyasr_alloc(b.length);
    new Uint8Array(this.x.memory.buffer).set(b, p);
    return p;
  }

  private withBytes<T>(b: Uint8Array, use: (p: number) => T): T {
    const p = this.bytes(b);
    try {
      return use(p);
    } finally {
      this.x.tinyasr_dealloc(p, b.length);
    }
  }

  private withSound<T>(pcm: Float32Array, use: (p: number) => T): T {
    const p = this.x.tinyasr_alloc(pcm.length * 4);
    new Float32Array(this.x.memory.buffer, p, pcm.length).set(pcm);
    try {
      return use(p);
    } finally {
      this.x.tinyasr_dealloc(p, pcm.length * 4);
    }
  }

  private text(p: number): string {
    const m = new Uint8Array(this.x.memory.buffer);
    return new TextDecoder().decode(m.slice(p, m.indexOf(0, p)));
  }

  private made(handle: number): number {
    if (!handle) throw new Error(this.text(this.error));
    return handle;
  }

  private async vadFile(): Promise<Uint8Array> {
    return (this.vad ??= await this.part('speech'));
  }

  private async listener(): Promise<{ readonly model: number; readonly codes: readonly string[] }> {
    if (this.lid) return this.lid;
    const file = await this.part('language');
    const model = this.withBytes(file, (p) => this.x.tinylid_load(p, file.length));
    const vad = await this.vadFile();
    if (!model || this.withBytes(vad, (p) => this.x.tinylid_set_vad(model, p, vad.length)) !== 0) throw new Error('The language model didn’t load');
    const codes = Array.from({ length: this.x.tinylid_num_languages(model) }, (_, i) => this.text(this.x.tinylid_language(model, i)));
    return (this.lid = { model, codes });
  }

  private async recognizer(language: string): Promise<number> {
    const had = this.models.get(language);
    if (had) return had;
    if (!this.known.includes(language)) throw new Error(`No recognizer for ${language}`);
    const file = await this.part(language);
    const vad = await this.vadFile();
    const model = this.made(this.withBytes(file, (a) => this.withBytes(vad, (v) => this.x.tinyasr_load(a, file.length, v, vad.length, this.error, ERROR_LENGTH))));
    this.models.set(language, model);
    return model;
  }

  async load(language: string): Promise<void> {
    await this.listener();
    if (language !== 'auto') await this.recognizer(language);
  }

  /** Only the speech in it: music, noise and silence left out. */
  private async speech(pcm: Float32Array): Promise<Float32Array> {
    const { model } = await this.listener();
    return this.withSound(pcm, (p) =>
      this.withSound(new Float32Array(pcm.length), (out) => {
        const n = Math.max(0, Number(this.x.tinylid_speech(model, p, pcm.length, out)));
        return new Float32Array(this.x.memory.buffer, out, n).slice();
      }),
    );
  }

  /** Which of its languages it hears; `other`: none of them, but this one. */
  private async hear(speech: Float32Array, expected: string | undefined): Promise<{ readonly ours: string; readonly other?: string }> {
    const { model, codes } = await this.listener();
    const shares = this.withSound(speech, (p) =>
      this.withSound(new Float32Array(codes.length), (out) => {
        if (this.x.tinylid_predict(model, p, speech.length, RATE, 0, out) !== 0) throw new Error('The language couldn’t be heard');
        return new Float32Array(this.x.memory.buffer, out, codes.length).slice();
      }),
    );
    const share = (code: string): number => shares[codes.indexOf(code)] ?? 0;
    const likeliest = this.known.reduce((a, b) => (share(b) > share(a) ? b : a));
    const short = expected !== undefined && speech.length / RATE < SHORT_S && share(likeliest) < share(expected) * FAR_LIKELIER;
    const ours = short ? expected : likeliest;
    const all = this.known.reduce((sum, code) => sum + share(code), 0);
    const least = ANOTHER_LANGUAGE.find((l) => speech.length / RATE >= l.after)?.least ?? 0;
    if (all >= least) return { ours };
    return { ours, other: codes[shares.indexOf(Math.max(...shares))]! };
  }

  /** All of it at once: as exact as live, for a tenth of the work. */
  private whole(model: number, language: string, pcm: Float32Array): string {
    const file = this.made(this.withBytes(new TextEncoder().encode(`${language}\0`), (l) => this.x.tinyasr_file_new(model, l, 0, this.error, ERROR_LENGTH)));
    try {
      this.withSound(pcm, (p) => this.x.tinyasr_file_push(file, p, pcm.length));
      this.x.tinyasr_file_finish(file);
      const words: Word[] = [];
      for (let piece = this.x.tinyasr_file_next(file); piece; piece = this.x.tinyasr_file_next(file)) words.push(...(JSON.parse(this.text(piece)) as Word[]));
      return joinWords(words);
    } finally {
      this.x.tinyasr_file_free(file);
    }
  }

  /** As if it were being said now: it sometimes hears what `whole` missed. */
  private live(model: number, language: string, pcm: Float32Array): string {
    const session = this.made(this.withBytes(new TextEncoder().encode(`${language}\0`), (l) => this.x.tinyasr_session_new(model, l, this.x.tinyasr_clock(), 0, 0, this.error, ERROR_LENGTH)));
    try {
      let words: Word[] = [];
      const take = (p: number): void => {
        if (!p) return;
        for (const e of JSON.parse(this.text(p)) as LiveEvent[]) {
          if (e.type === 'commit') words = [...words, ...(e.words ?? [])];
          else if (e.type === 'replace') words = [...(e.words ?? [])];
        }
      };
      for (let at = 0; at < pcm.length; at += LIVE_PIECE) {
        const piece = pcm.subarray(at, at + LIVE_PIECE);
        take(this.withSound(piece, (p) => this.x.tinyasr_session_push(session, p, piece.length)));
      }
      take(this.x.tinyasr_session_finish(session));
      return joinWords(words);
    } finally {
      this.x.tinyasr_session_free(session);
    }
  }

  /** `hint`: with 'auto', the language expected, for when there's little to go by. */
  async write(pcm: Float32Array, language: string, hint?: string): Promise<TinyAsrSaid> {
    const speech = await this.speech(pcm);
    let its = language;
    if (language === 'auto') {
      const expected = hint && this.known.includes(hint) ? hint : undefined;
      const heard = speech.length ? await this.hear(speech, expected) : undefined;
      if (heard?.other) return { text: '', language: heard.other, missed: 'language' };
      its = heard?.ours ?? expected ?? this.known[0]!;
    }
    const model = await this.recognizer(its);
    const seconds = speech.length / RATE;
    const enough = (text: string): boolean => countWords(text) >= Math.max(1, seconds * WORDS_A_SECOND);
    let text = this.whole(model, its, pcm);
    if (seconds >= SAID_S && !enough(text)) {
      const again = this.live(model, its, pcm);
      if (countWords(again) > countWords(text)) text = again;
    }
    if (!text && seconds >= SAID_S) return { text, language: its, missed: 'words' };
    return { text, ...(text ? { language: its } : {}) };
  }
}

const countWords = (text: string): number => text.split(/\s+/).filter(Boolean).length;

function joinWords(words: readonly Word[]): string {
  return words.map((w) => (w.join ? w.text : ` ${w.text}`)).join('').trim();
}
