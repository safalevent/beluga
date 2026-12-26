import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { sha512 } from '../shared/sha512.js';
import { tarCommand } from '../shared/tar.js';

/**
 * Graphics card support for the voice models on Linux and Windows: the engine's Vulkan build. The
 * app leaves it out (not everyone has a card, or speaks), and gets it when you ask in Settings ›
 * Voice: the exact package the build pinned (voice-gpu.json beside package.json, written by
 * scripts/build-sidecar.mjs), checked, into ~/.beluga/voice/gpu/<version>/. Without a pin (a Mac,
 * or run from source, where npm installed it) there's nothing to get.
 */

const Pin = z.object({ name: z.string().regex(/^@fugood\/node-whisper-[a-z0-9-]+$/), version: z.string().regex(/^[\w.-]+$/), url: z.string().url(), integrity: z.string().startsWith('sha512-') });
export type VoiceGpuPin = z.infer<typeof Pin>;

const MANIFEST = new URL('../../voice-gpu.json', import.meta.url);
/** What it downloads, about: the exact size comes with the answer. */
const ABOUT_BYTES = 12_500_000;

export function voiceGpuPin(file: URL | string = MANIFEST): VoiceGpuPin | undefined {
  try {
    return Pin.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return undefined; // no pin: nothing to get
  }
}

/** Linux without a graphics device (a server): nothing to offer. Windows always has one. */
const hasCard = (): boolean => process.platform !== 'linux' || existsSync('/dev/dri') || existsSync('/dev/nvidiactl') || existsSync('/dev/dxg');

export interface VoiceGpuView {
  readonly bytes: number;
  readonly ready: boolean;
  readonly progress?: number;
  readonly error?: string;
}

export class VoiceGpu {
  private getting: { got: number; done: Promise<void> } | undefined;
  private failed: string | undefined;

  constructor(
    /** ~/.beluga/voice/gpu */
    private readonly dirOf: () => string,
    private readonly download: (url: string, to: string, onBytes: (n: number) => void) => Promise<void>,
    private readonly pin: VoiceGpuPin | undefined = voiceGpuPin(),
    private readonly card: () => boolean = hasCard,
  ) {}

  private modules(pin: VoiceGpuPin): string {
    return path.join(this.dirOf(), pin.version, 'node_modules');
  }

  private here(pin: VoiceGpuPin): boolean {
    return existsSync(path.join(this.modules(pin), pin.name, 'index.node'));
  }

  /** What the engine may use: undefined, only the processor; `modules`, where the Vulkan build is when npm didn't install it. */
  use(): { readonly modules?: string } | undefined {
    if (!this.pin) return {};
    return this.here(this.pin) ? { modules: this.modules(this.pin) } : undefined;
  }

  /** For Settings: nothing to say where there's nothing to get. */
  view(): VoiceGpuView | undefined {
    if (!this.pin) return undefined;
    const ready = this.here(this.pin);
    if (!ready && !this.card()) return undefined;
    return { bytes: ABOUT_BYTES, ready, ...(this.getting ? { progress: Math.min(0.99, this.getting.got / ABOUT_BYTES) } : this.failed && !ready ? { error: this.failed } : {}) };
  }

  /** You had it, and Beluga's update brought a new version of it: get that one too. */
  outdated(): boolean {
    if (!this.pin || this.here(this.pin) || this.getting || this.failed) return false;
    try {
      return readdirSync(this.dirOf()).some((v) => !v.endsWith('.part') && !v.endsWith('.tgz'));
    } catch {
      return false; // never had one
    }
  }

  /** Get it (one download, whoever asks). It throws when it can't, and says so in `view` too. */
  get(): Promise<void> {
    const pin = this.pin;
    if (!pin || this.here(pin)) return Promise.resolve();
    if (this.getting) return this.getting.done;
    this.failed = undefined;
    const g = { got: 0, done: Promise.resolve() };
    g.done = this.install(pin, (n) => (g.got += n))
      .catch((e: unknown) => {
        this.failed = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        throw e;
      })
      .finally(() => (this.getting = undefined));
    this.getting = g;
    return g.done;
  }

  private async install(pin: VoiceGpuPin, onBytes: (n: number) => void): Promise<void> {
    const dir = this.dirOf();
    const tgz = path.join(dir, `${pin.version}.tgz`);
    const part = path.join(dir, `${pin.version}.part`);
    const into = path.join(part, 'node_modules', pin.name);
    try {
      await rm(part, { recursive: true, force: true });
      await mkdir(into, { recursive: true, mode: 0o700 });
      await this.download(pin.url, tgz, onBytes);
      if ((await sha512(tgz)) !== pin.integrity) throw new Error('The download didn’t match what this Beluga expects');
      await promisify(execFile)(tarCommand(), ['-xzf', tgz, '-C', into, '--strip-components=1'], { windowsHide: true });
      await rm(path.join(dir, pin.version), { recursive: true, force: true });
      await rename(part, path.join(dir, pin.version));
    } finally {
      await rm(tgz, { force: true });
      await rm(part, { recursive: true, force: true });
    }
    // Older versions go; one still in use on Windows can't yet, and goes the next time.
    for (const old of readdirSync(dir)) if (old !== pin.version) await rm(path.join(dir, old), { recursive: true, force: true }).catch(() => undefined);
  }
}
