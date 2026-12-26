import type { ContextId, VoiceAnswer, VoiceAsk, VoiceOptions } from './voice-engine.js';

/**
 * The process that holds the voice models on Linux and Windows (voice-engine.ts starts it), so a
 * graphics driver that crashes ends this one and not Beluga. It loads one build of the engine
 * (its first argument: 'vulkan' or 'default') and answers what it's asked, one at a time.
 */

interface Context {
  transcribe(file: string, o: VoiceOptions): { promise: Promise<{ result: string; language?: string }> };
  release(): Promise<void>;
}
interface Native {
  initWhisper(o: { filePath: string; useGpu: boolean }, variant: string): Promise<Context>;
  initParakeet(o: { filePath: string; useGpu: boolean }, variant: string): Promise<Context>;
  toggleNativeLog(on: boolean): Promise<void>;
  addNativeLogListener(listener: (level: string, text: string) => void): { remove(): void };
}

/** The engine's log comes through the event loop: this long after a model loaded, all of it is here. */
const LOG_SETTLES_MS = 50;

const variant = process.argv[2] ?? 'default';
const contexts = new Map<ContextId, Context>();
let last: ContextId = 0;

const native = async (): Promise<Native> => (await import('@fugood/whisper.node')) as unknown as Native;

async function answer(m: VoiceAsk): Promise<VoiceAnswer> {
  if (m.do === 'load') {
    const n = await native();
    const log: string[] = [];
    await n.toggleNativeLog(true);
    const listening = n.addNativeLogListener((_level, text) => void log.push(text));
    try {
      const o = { filePath: m.file, useGpu: variant !== 'default' };
      const ctx = await (m.kind === 'parakeet' ? n.initParakeet(o, variant) : n.initWhisper(o, variant));
      await new Promise((r) => setTimeout(r, LOG_SETTLES_MS));
      contexts.set(++last, ctx);
      return { id: m.id, loaded: last, log: log.join('') };
    } finally {
      listening.remove();
    }
  }
  const ctx = contexts.get(m.context);
  if (!ctx) throw new Error('That model isn’t loaded');
  if (m.do === 'release') {
    contexts.delete(m.context);
    await ctx.release();
    return { id: m.id };
  }
  const { result, language } = await ctx.transcribe(m.audio, m.options).promise;
  return { id: m.id, said: { result, ...(language ? { language } : {}) } };
}

process.on('message', (m: VoiceAsk) => {
  void answer(m)
    .catch((e: unknown): VoiceAnswer => ({ id: m.id, error: e instanceof Error ? e.message : String(e) }))
    .then((a) => process.send?.(a));
});
// Beluga has gone: so does this.
process.on('disconnect', () => process.exit(0));
