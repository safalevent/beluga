import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { VoiceMacView } from '../companion/protocol.js';
import { unknownLanguage, whyMissed } from '../shared/voice-missed.js';
import { type TinyAsrPin, TINYASR_BYTES, TINYASR_FILES, TINYASR_FOLDER, TINYASR_LANGUAGES, VOICE_MODELS, voiceKnows } from '../shared/voice-models.js';
import { belugaHome } from './home.js';
import { DamagedModel, TinyAsr, type TinyAsrFiles } from './tinyasr.js';
import { removeVoiceLeftovers, voiceLeftovers } from './voice-leftovers.js';
import { ASSISTANT_TITLE, THE_COMPUTER } from '../shared/assistant.js';

/**
 * This computer writes down what you said (BLG-140, BLG-144, BLG-1936): on the phone (it `put`s the WAV
 * and calls companion.transcribe), in the desktop app (voice.transcribe) or in a call. TinyASR does it, on the
 * processor, in English, Turkish and Italian (tinyasr.ts). The audio is deleted once it's written down, and goes
 * nowhere else. The model comes the first time it's asked for, into ~/.beluga/voice: each file to a part
 * file first, and only one with the right hash gets its name.
 */

const MODEL = VOICE_MODELS.tinyasr;
const BYTES = TINYASR_BYTES;
/** The model stays loaded this long after it last wrote something down. */
const IDLE_MS = 3 * 60_000;

/** What writes it down (a test stands in for it). */
export type VoiceWriter = Pick<TinyAsr, 'load' | 'write' | 'close'>;
export interface Transcript {
  readonly text: string;
  readonly language?: string;
  readonly ms: number;
  /** Something was said, and it isn't written down: why, in words for whoever spoke. With `language`, it was in one it doesn't know. */
  readonly missed?: { readonly why: string; readonly language?: string };
}

export class LocalVoice {
  private getting: { got: number; done: Promise<void> } | undefined;
  private failed: string | undefined;
  private readonly writer: VoiceWriter;
  private idle: ReturnType<typeof setTimeout> | undefined;
  /** One at a time: it has one thread. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    /** ~/.beluga/voice, asked for only when the model is (so making one touches nothing). */
    private readonly dirOf: () => string,
    makeWriter: (files: () => TinyAsrFiles) => VoiceWriter = (files) => new TinyAsr(files),
    private readonly download: (url: string, to: string, onBytes: (n: number) => void) => Promise<void> = fetchTo,
    private readonly pins: readonly TinyAsrPin[] = TINYASR_FILES,
  ) {
    this.writer = makeWriter(() => this.files());
  }

  private folder(): string {
    return path.join(this.dirOf(), TINYASR_FOLDER);
  }

  private files(): TinyAsrFiles {
    const of = (what: TinyAsrPin['for']) => {
      const pin = this.pins.find((p) => p.for === what)!;
      return { path: path.join(this.folder(), pin.name), sha256: pin.sha256 };
    };
    return { vad: of('speech'), lid: of('language'), languages: Object.fromEntries(TINYASR_LANGUAGES.map((l) => [l, of(l)])) };
  }

  private async missing(): Promise<TinyAsrPin[]> {
    const here = await Promise.all(this.pins.map((p) => stat(path.join(this.folder(), p.name)).then((s) => s.size === p.bytes, () => false)));
    return this.pins.filter((_, i) => !here[i]);
  }

  /** The model here: ready, or coming and how far. */
  async status(): Promise<VoiceMacView> {
    const ready = !(await this.missing()).length;
    const g = this.getting;
    return { models: [{ model: MODEL.id, bytes: BYTES, ready, ...(g ? { progress: Math.min(1, g.got / BYTES) } : {}), ...(this.failed && !g && !ready ? { error: this.failed } : {}) }] };
  }

  /** Get it now → where it stands. One that's here is loaded, so the first words don't wait for it. */
  async prepare(language = 'auto'): Promise<VoiceMacView> {
    if ((await this.missing()).length) void this.get().catch(() => {});
    else
      void this.writer
        .load(voiceKnows(MODEL.id, language) ? language : 'auto')
        .catch((e: unknown) => this.mend(e))
        .finally(() => this.letGoLater());
    return this.status();
  }

  private get(): Promise<void> {
    if (this.getting) return this.getting.done;
    const g = { got: 0, done: Promise.resolve() };
    g.done = this.fetchMissing((n) => (g.got += n))
      .then(
        () => void (this.failed = undefined),
        (e: unknown) => {
          this.failed = (e instanceof Error ? e.message : String(e)).slice(0, 300);
          throw e;
        },
      )
      .finally(() => (this.getting = undefined));
    this.getting = g;
    return g.done;
  }

  private async fetchMissing(onBytes: (n: number) => void): Promise<void> {
    const missing = await this.missing();
    onBytes(this.pins.filter((p) => !missing.includes(p)).reduce((n, p) => n + p.bytes, 0));
    await mkdir(this.folder(), { recursive: true, mode: 0o700 });
    for (const pin of missing) {
      const file = path.join(this.folder(), pin.name);
      const part = `${file}.part`;
      try {
        await rm(part, { force: true });
        await this.download(pin.url, part, onBytes);
        if ((await sha256(part)) !== pin.sha256) throw new Error(`${MODEL.label} came damaged; try again`);
        await rename(part, file);
      } finally {
        await rm(part, { force: true });
      }
    }
  }

  /** A damaged file goes, and comes again. */
  private async mend(e: unknown): Promise<void> {
    if (!(e instanceof DamagedModel)) return;
    await rm(e.file, { force: true });
    void this.get().catch(() => {});
  }

  private letGoLater(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.queue.then(() => this.writer.close()).catch(() => {}), IDLE_MS);
    this.idle.unref?.();
  }

  private async mustBeHere(): Promise<void> {
    if (!(await this.missing()).length) return;
    void this.get().catch(() => {});
    throw new Error(`${ASSISTANT_TITLE} is still getting ${MODEL.label} (${Math.round(((this.getting?.got ?? 0) / BYTES) * 100)}%)`);
  }

  /**
   * The words in a WAV (deleted after, whatever happens). Silence has none (''); speech that can't be written
   * down says so (`missed`), and is never left out silently. `hint`: with 'auto', the language to take when a word is too short to tell.
   */
  async transcribe(audio: string, a: { readonly language: string; readonly hint?: string | undefined }): Promise<Transcript> {
    try {
      if (!voiceKnows(MODEL.id, a.language)) return { text: '', ms: 0, missed: { why: unknownLanguage(a.language), language: a.language } };
      await this.mustBeHere();
      const run = this.queue.then(async () => {
        const t = Date.now();
        try {
          if (this.idle) clearTimeout(this.idle);
          return { said: await this.writer.write(audio, a.language, a.hint), ms: Date.now() - t };
        } finally {
          this.letGoLater();
        }
      });
      this.queue = run.catch(() => {});
      const { said, ms } = await run;
      if (said.missed === 'language') return { text: '', ms, missed: { why: whyMissed(said), language: said.language! } };
      if (said.missed) return { text: '', ms, missed: { why: whyMissed(said) } };
      return { text: said.text, ...(said.language ? { language: said.language } : {}), ms };
    } catch (e) {
      await this.mend(e);
      throw e instanceof DamagedModel ? new Error(`${MODEL.label} was damaged on ${THE_COMPUTER}: ${ASSISTANT_TITLE} is getting it again`) : e;
    } finally {
      await rm(audio, { force: true });
    }
  }

  /**
   * Beluga started: a computer that had Whisper or Parakeet gets TinyASR in their place, and only once it's
   * here do their files go. Without a connection they wait for the next start.
   */
  async moveOver(): Promise<void> {
    if (!(await voiceLeftovers(this.dirOf())).length) return;
    await this.get();
    await removeVoiceLeftovers(this.dirOf());
  }

  /** The daemon stops: let go of the model. */
  async close(): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    await this.writer.close();
  }
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** A file from the web, counting bytes as they come. */
async function fetchTo(url: string, to: string, onBytes: (n: number) => void): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Couldn’t get the model (${res.status})`);
  const count = new Transform({
    transform(chunk: Buffer, _e, done) {
      onBytes(chunk.length);
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as never), count, createWriteStream(to, { mode: 0o600 }));
}

let shared: LocalVoice | undefined;
/** The one of this daemon: the phone and the desktop app share its loaded model and its queue. */
export function sharedVoice(): LocalVoice {
  return (shared ??= new LocalVoice(() => path.join(belugaHome(), 'voice')));
}
