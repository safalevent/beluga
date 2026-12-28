import type { ChildProcess } from 'node:child_process';
import { fork } from './proc.js';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { type Card, cardsIn, pickCard, usedGpu } from './voice-cards.js';

/**
 * Where the voice models run on Linux and Windows. (On a Mac the engine's own build has the GPU, and
 * voice.ts loads it directly.) What suits each computer is found out there, not set:
 *
 * - The Vulkan build runs on AMD, Intel and NVIDIA, once you got it (voice-gpu.ts); until then the
 *   processor does the work. Without Vulkan on the computer its package loads the plain one,
 *   and without a graphics card it runs on the processor.
 * - With a card of its own beside the processor's built-in graphics, that card.
 * - Built-in graphics or an old card can be slower than the processor: both are timed once, while
 *   nobody speaks, and the faster one is kept (in ~/.beluga/voice/engine.json) for a while.
 * - It all runs in another process: a driver that crashes or hangs ends that one, and the same
 *   recording is written down on the processor.
 */

export type VoiceKind = 'whisper' | 'parakeet';
export type ContextId = number;
export interface VoiceOptions {
  readonly language?: string;
  readonly prompt?: string;
  readonly temperatureInc?: number;
}
export interface Said {
  readonly result: string;
  readonly language?: string;
}
export type VoiceAsk = { readonly id: number } & (
  | { readonly do: 'load'; readonly kind: VoiceKind; readonly file: string }
  | { readonly do: 'transcribe'; readonly context: ContextId; readonly audio: string; readonly options: VoiceOptions }
  | { readonly do: 'release'; readonly context: ContextId }
);
export interface VoiceAnswer {
  readonly id: number;
  readonly error?: string;
  readonly loaded?: ContextId;
  readonly log?: string;
  readonly said?: Said;
}

/** A loaded model: what voice.ts holds. */
export interface VoiceContext {
  transcribe(file: string, o: VoiceOptions): { promise: Promise<Said> };
  release(): Promise<void>;
  /** The graphics card it runs on, or 'cpu'. */
  readonly on?: string;
}

const LOAD_MS = 2 * 60_000;
/** A driver that hangs: the card's first run also builds its programs, which can take a minute. */
const GPU_MS = 2 * 60_000;
const CPU_MS = 10 * 60_000;
/** After the card failed (its memory was full, its driver crashed), the processor is used this long. */
const GPU_RESTS_MS = 30 * 60_000;
/** Nobody has spoken for this long: time the card and the processor. */
const TRIAL_AFTER_MS = 10_000;
/** The processor must be this much faster to be kept: the card leaves it free for your work. */
const CPU_WINS = 0.8;
/** A choice is measured again after this long (a new driver, another card). */
const CHOICE_LASTS_MS = 30 * 24 * 60 * 60_000;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Unnumbered = VoiceAsk extends infer A ? (A extends VoiceAsk ? Omit<A, 'id'> : never) : never;

/** One engine process and the questions it still has to answer. */
class EngineProcess {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, { resolve(a: VoiceAnswer): void; reject(e: Error): void; timer: NodeJS.Timeout }>();
  private last = 0;
  private busy: Promise<unknown> = Promise.resolve();
  models = 0;
  dead = false;

  constructor(script: Script, variant: 'vulkan' | 'default', env: NodeJS.ProcessEnv = {}) {
    // Its output goes nowhere: the engine writes pages of it for each model.
    this.child = fork(script.file, [variant], { execArgv: script.execArgv, env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true } as Parameters<typeof fork>[2]);
    this.child.on('message', (a) => this.answered(a as VoiceAnswer));
    this.child.on('error', (e) => this.gone(e.message));
    this.child.on('exit', (code, signal) => this.gone(`it stopped (${signal ?? code})`));
    // A loaded model never keeps Beluga running.
    this.child.unref();
    this.child.channel?.unref();
  }

  private answered(a: VoiceAnswer): void {
    const w = this.waiting.get(a.id);
    if (!w) return;
    this.waiting.delete(a.id);
    clearTimeout(w.timer);
    if (a.error !== undefined) w.reject(new Error(a.error));
    else w.resolve(a);
  }

  private gone(why: string): void {
    this.dead = true;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.reject(new Error(why));
    }
    this.waiting.clear();
  }

  /** One at a time: a model can't do two things at once, and `ms` counts from when it's this one's turn. */
  ask(m: Unnumbered, ms: number): Promise<VoiceAnswer> {
    const turn = this.busy.then(() => this.send(m, ms));
    this.busy = turn.catch(() => undefined);
    return turn;
  }

  private send(m: Unnumbered, ms: number): Promise<VoiceAnswer> {
    if (this.dead) return Promise.reject(new Error('it stopped'));
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.gone('it took too long');
        this.child.kill('SIGKILL');
      }, ms);
      this.waiting.set(id, { resolve, reject, timer });
      this.child.send({ ...m, id }, (e) => {
        if (e) this.gone(e.message);
      });
    });
  }

  end(): void {
    this.gone('it was ended');
    this.child.kill('SIGKILL');
  }
}

export interface Script {
  readonly file: string;
  readonly execArgv: string[];
}

/** Compiled beside this file; from source (tsx) it runs as this process does. */
function childScript(): Script {
  const js = fileURLToPath(new URL('./voice-engine-child.js', import.meta.url));
  return existsSync(js) ? { file: js, execArgv: [] } : { file: js.replace(/\.js$/, '.ts'), execArgv: process.execArgv };
}

/** Where a model is loaded: which process, and on what. */
interface Place {
  readonly process: EngineProcess;
  readonly context: ContextId;
  /** The card, or undefined on the processor. */
  readonly card?: Card;
}

const Choices = z.record(z.string(), z.object({ on: z.enum(['gpu', 'cpu']), at: z.number(), gpuMs: z.number(), cpuMs: z.number() }));
type Choices = z.infer<typeof Choices>;

export class VoiceEngine {
  private gpu: EngineProcess | undefined;
  private cpu: EngineProcess | undefined;
  /** The one card the process may see (GGML_VK_VISIBLE_DEVICES), when it isn't the first. */
  private pinned: string | undefined;
  private gpuRestsUntil = 0;
  /** One model is loaded at a time: the first one finds the card. */
  private loading: Promise<unknown> = Promise.resolve();

  constructor(
    /** Where the choice between card and processor is kept. */
    private readonly choicesFile: () => string,
    private readonly opts: { readonly script?: Script; /** The Vulkan build, when it's here (voice-gpu.ts). */ readonly gpu?: () => { readonly modules?: string } | undefined; readonly trialAfterMs?: number; readonly log?: (line: string) => void } = {},
  ) {}

  initWhisper = (o: { filePath: string }): Promise<VoiceContext> => this.open('whisper', o.filePath);
  initParakeet = (o: { filePath: string }): Promise<VoiceContext> => this.open('parakeet', o.filePath);

  private log(line: string): void {
    (this.opts.log ?? ((l: string) => console.warn(`[voice] ${l}`)))(line);
  }

  private async open(kind: VoiceKind, file: string): Promise<VoiceContext> {
    let at = await this.place(kind, file);
    let released = false;
    let uses = 0;
    let trial: NodeJS.Timeout | undefined;
    const run = async (audio: string, options: VoiceOptions): Promise<Said> => {
      uses++;
      clearTimeout(trial);
      if (at.process.dead) at = await this.place(kind, file);
      try {
        return await this.transcribe(at, audio, options);
      } catch (e) {
        if (!at.card) throw e;
        this.gpuFailed(errorText(e));
        await this.letGo(at);
        at = await this.place(kind, file);
        return await this.transcribe(at, audio, options);
      } finally {
        if (at.card && !released) {
          const seen = uses;
          trial = setTimeout(() => {
            void this.fasterOnCpu(kind, file, at, () => released || uses !== seen).then(async (better) => {
              if (!better) return;
              if (released || uses !== seen) return this.letGo(better);
              const was = at;
              at = better;
              await this.letGo(was);
            });
          }, this.opts.trialAfterMs ?? TRIAL_AFTER_MS);
          trial.unref();
        }
      }
    };
    return {
      transcribe: (audio, options) => ({ promise: run(audio, options) }),
      release: async () => {
        released = true;
        clearTimeout(trial);
        await this.letGo(at);
      },
      get on() {
        return at.card ? at.card.name : 'cpu';
      },
    };
  }

  private async transcribe(at: Place, audio: string, options: VoiceOptions): Promise<Said> {
    const a = await at.process.ask({ do: 'transcribe', context: at.context, audio, options }, at.card ? GPU_MS : CPU_MS);
    return a.said!;
  }

  /** Load a model where it runs best here. */
  private place(kind: VoiceKind, file: string): Promise<Place> {
    const next = this.loading.then(async () => {
      if (!this.vulkan() || Date.now() < this.gpuRestsUntil || (await this.choice(file)) === 'cpu') return this.onCpu(kind, file);
      try {
        return await this.onGpu(kind, file);
      } catch (e) {
        this.gpuFailed(errorText(e));
        return this.onCpu(kind, file);
      }
    });
    this.loading = next.catch(() => undefined);
    return next;
  }

  private gpuFailed(why: string): void {
    this.gpuRestsUntil = Date.now() + GPU_RESTS_MS;
    this.log(`The graphics card couldn’t write this down, so the processor does: ${why}`);
  }

  private async load(p: EngineProcess, kind: VoiceKind, file: string): Promise<{ context: ContextId; log: string }> {
    p.models++;
    try {
      const a = await p.ask({ do: 'load', kind, file }, LOAD_MS);
      return { context: a.loaded!, log: a.log ?? '' };
    } catch (e) {
      this.unload(p);
      throw e;
    }
  }

  private async onCpu(kind: VoiceKind, file: string): Promise<Place> {
    if (!this.cpu || this.cpu.dead) this.cpu = new EngineProcess(this.script(), 'default');
    const p = this.cpu;
    return { process: p, context: (await this.load(p, kind, file)).context };
  }

  private async onGpu(kind: VoiceKind, file: string): Promise<Place> {
    const fresh = !this.gpu || this.gpu.dead;
    if (fresh) this.gpu = this.gpuProcess(this.pinned);
    const p = this.gpu!;
    const { context, log } = await this.load(p, kind, file);
    if (!usedGpu(log)) return { process: p, context };
    const cards = cardsIn(log);
    const first: Place = { process: p, context, card: cards[0] ?? { index: 0, name: 'GPU', builtIn: false } };
    const want = pickCard(cards);
    // Someone who set which cards the engine sees means it.
    if (!fresh || !want || want.index === 0 || this.pinned !== undefined || process.env.GGML_VK_VISIBLE_DEVICES !== undefined) return first;
    return (await this.onCard(want, kind, file)) ?? first;
  }

  /**
   * The same model on another card. The engine lists only cards it can use, but takes a card by its
   * place among all of them: the names tell whether it's the one meant.
   */
  private async onCard(want: Card, kind: VoiceKind, file: string): Promise<Place | undefined> {
    for (let i = want.index; i < want.index + 3; i++) {
      const p = this.gpuProcess(String(i));
      try {
        const { context, log } = await this.load(p, kind, file);
        const card = cardsIn(log)[0];
        if (usedGpu(log) && card?.name === want.name && !card.builtIn) {
          this.gpu?.end();
          this.gpu = p;
          this.pinned = String(i);
          return { process: p, context, card };
        }
      } catch {
        // Not a card, or not one that works: the next one, or the first card after all.
      }
      p.end();
    }
    return undefined;
  }

  private gpuProcess(card: string | undefined): EngineProcess {
    const modules = this.vulkan()?.modules;
    // Where the engine's package looks for its builds after its own node_modules.
    return new EngineProcess(this.script(), 'vulkan', { ...(modules ? { NODE_PATH: modules } : {}), ...(card === undefined ? {} : { GGML_VK_VISIBLE_DEVICES: card }) });
  }

  private vulkan(): { readonly modules?: string } | undefined {
    return this.opts.gpu ? this.opts.gpu() : {};
  }

  private script(): Script {
    return this.opts.script ?? childScript();
  }

  private async letGo(at: Place): Promise<void> {
    if (!at.process.dead && at.process.models > 1) await at.process.ask({ do: 'release', context: at.context }, LOAD_MS).catch(() => undefined);
    this.unload(at.process);
  }

  /** With its last model gone the process ends, and gives back all the memory it held. */
  private unload(p: EngineProcess): void {
    p.models--;
    if (p.models <= 0) p.end();
  }

  // ---- the card or the processor

  private async choices(): Promise<Choices> {
    try {
      return Choices.parse(JSON.parse(await readFile(this.choicesFile(), 'utf8')));
    } catch {
      return {}; // none yet, or not one of ours: measured again
    }
  }

  private async choice(file: string): Promise<'gpu' | 'cpu' | undefined> {
    const c = (await this.choices())[path.basename(file)];
    return c && Date.now() - c.at < CHOICE_LASTS_MS ? c.on : undefined;
  }

  /** Time both, once: the model loaded on the processor when that's faster. `stop`: someone speaks, so not now. */
  private async fasterOnCpu(kind: VoiceKind, file: string, gpu: Place, stop: () => boolean): Promise<Place | undefined> {
    if ((await this.choice(file)) || stop()) return undefined;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'beluga-voice-trial-'));
    let cpu: Place | undefined;
    try {
      const audio = path.join(dir, 'tone.wav');
      await writeFile(audio, toneWav(), { mode: 0o600 });
      const time = async (at: Place): Promise<number | undefined> => {
        let ms = 0;
        // Twice: the first run warms up.
        for (let i = 0; i < 2; i++) {
          if (stop()) return undefined;
          const t = performance.now();
          await this.transcribe(at, audio, kind === 'whisper' ? { language: 'en', temperatureInc: 0 } : {});
          ms = Math.round(performance.now() - t);
        }
        return stop() ? undefined : ms;
      };
      const gpuMs = await time(gpu);
      if (gpuMs === undefined) return undefined;
      cpu = await this.onCpu(kind, file);
      const cpuMs = await time(cpu);
      if (cpuMs === undefined) return undefined;
      const on = cpuMs < gpuMs * CPU_WINS ? 'cpu' : 'gpu';
      this.log(`${path.basename(file)}: ${gpuMs} ms on ${gpu.card?.name}, ${cpuMs} ms on the processor, so it runs on ${on === 'cpu' ? 'the processor' : 'the card'}`);
      await mkdir(path.dirname(this.choicesFile()), { recursive: true, mode: 0o700 });
      await writeFile(this.choicesFile(), JSON.stringify({ ...(await this.choices()), [path.basename(file)]: { on, at: Date.now(), gpuMs, cpuMs } }), { mode: 0o600 });
      if (on === 'gpu') return undefined;
      const better = cpu;
      cpu = undefined;
      return better;
    } catch (e) {
      this.log(`Couldn’t time the graphics card against the processor: ${errorText(e)}`);
      return undefined;
    } finally {
      if (cpu) await this.letGo(cpu);
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** Five seconds of a quiet tone (16 kHz, mono): the same work for both, and nobody's voice. */
export function toneWav(seconds = 5): Buffer {
  const rate = 16_000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(800 * Math.sin((2 * Math.PI * 220 * i) / rate)), 44 + i * 2);
  return b;
}
