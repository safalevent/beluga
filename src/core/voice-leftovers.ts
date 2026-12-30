import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * What Whisper and Parakeet left in ~/.beluga/voice (up to 1.5 GB): their models, one that came half,
 * the graphics card's build of their engine and what was fastest on it. By name, so nothing else
 * in that folder is ever touched.
 */
const MODELS = ['ggml-large-v3-turbo-q8_0.bin', 'ggml-parakeet-tdt-0.6b-v3-q8_0.bin'];
const LEFT: readonly string[] = [...MODELS, ...MODELS.map((m) => `${m}.part`), 'engine.json', 'gpu'];

/** The ones that are here, as paths. */
export async function voiceLeftovers(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  return LEFT.filter((n) => names.includes(n)).map((n) => path.join(dir, n));
}

export async function removeVoiceLeftovers(dir: string): Promise<void> {
  for (const file of await voiceLeftovers(dir)) {
    const its = await lstat(file).catch(() => undefined);
    // A link goes itself, never what it points to.
    if (its) await rm(file, { recursive: its.isDirectory(), force: true });
  }
}
