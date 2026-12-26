import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cardsIn, pickCard } from '../src/core/voice-cards.js';
import { VoiceEngine } from '../src/core/voice-engine.js';

/** The voice models on Linux and Windows: the card, the processor, and what happens when a driver fails. */

const INTEL = 'Intel(R) UHD Graphics 770 (ADL-S GT1) (Intel open-source Mesa driver) | uma: 1 | fp16: 1';
const NVIDIA = 'NVIDIA GeForce RTX 4070 (NVIDIA) | uma: 0 | fp16: 1';

/**
 * An engine process that plays a computer: `cards` it lists, how long each run takes, and whether the
 * card's driver crashes. What it says is where it ran.
 */
function computer(o: { cards: string[]; gpuMs?: number; cpuMs?: number; crashes?: boolean }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-engine-'));
  const file = path.join(dir, 'child.mjs');
  writeFileSync(
    file,
    `const o = ${JSON.stringify(o)};
const gpu = process.argv[2] === 'vulkan' && o.cards.length > 0;
const only = process.env.GGML_VK_VISIBLE_DEVICES;
const cards = only === undefined ? o.cards : [o.cards[Number(only)]];
let busy = false;
process.on('message', (m) => {
  if (m.do === 'load') return process.send({ id: m.id, loaded: 1, log: gpu ? cards.map((c, i) => 'ggml_vulkan: ' + i + ' = ' + c + '\\n').join('') + 'whisper_backend_init_gpu: found GPU device 0: Vulkan0 (type: 1, cnt: 0)\\n' : 'no GPU found\\n' });
  if (m.do === 'release') return process.send({ id: m.id });
  if (gpu && o.crashes) process.kill(process.pid, 'SIGKILL');
  if (busy) return process.send({ id: m.id, error: 'busy' });
  busy = true;
  setTimeout(() => { busy = false; process.send({ id: m.id, said: { result: gpu ? cards[0].split(' (')[0] : 'cpu' } }); }, (gpu ? o.gpuMs : o.cpuMs) ?? 0);
});
process.on('disconnect', () => process.exit(0));
`,
  );
  const choices = path.join(dir, 'engine.json');
  const log: string[] = [];
  const engine = new VoiceEngine(() => choices, { script: { file, execArgv: [] }, trialAfterMs: 20, log: (l) => log.push(l) });
  return { engine, choices, log };
}

describe('the voice engine off a Mac', () => {
  it('reads the cards from the engine’s log', () => {
    const cards = cardsIn(`ggml_vulkan: Found 2 Vulkan devices:\nggml_vulkan: 0 = ${INTEL}\nggml_vulkan: 1 = ${NVIDIA}\n`);
    expect(cards).toEqual([
      { index: 0, name: 'Intel(R) UHD Graphics 770', builtIn: true },
      { index: 1, name: 'NVIDIA GeForce RTX 4070', builtIn: false },
    ]);
    expect(pickCard(cards)?.index).toBe(1);
    expect(pickCard([])).toBeUndefined();
  });

  it('takes the card of its own over built-in graphics, and the processor without any', async () => {
    const two = await computer({ cards: [INTEL, NVIDIA] }).engine.initWhisper({ filePath: '/m/a.bin' });
    expect((await two.transcribe('/a.wav', {}).promise).result).toBe('NVIDIA GeForce RTX 4070');
    expect(two.on).toBe('NVIDIA GeForce RTX 4070');
    await two.release();
    const none = await computer({ cards: [] }).engine.initWhisper({ filePath: '/m/a.bin' });
    expect((await none.transcribe('/a.wav', {}).promise).result).toBe('cpu');
    expect(none.on).toBe('cpu');
    await none.release();
  });

  it('writes the same recording down on the processor when the driver crashes', async () => {
    const { engine, log } = computer({ cards: [NVIDIA], crashes: true });
    const ctx = await engine.initParakeet({ filePath: '/m/a.bin' });
    expect((await ctx.transcribe('/a.wav', {}).promise).result).toBe('cpu');
    expect(log).toEqual([expect.stringMatching(/graphics card couldn’t/)]);
    await ctx.release();
  });

  it('times the card against the processor once, and keeps the faster one', async () => {
    const slow = computer({ cards: [INTEL], gpuMs: 150, cpuMs: 5 });
    const ctx = await slow.engine.initWhisper({ filePath: '/m/a.bin' });
    expect((await ctx.transcribe('/a.wav', {}).promise).result).toBe('Intel(R) UHD Graphics 770');
    await vi.waitFor(() => expect(ctx.on).toBe('cpu'), { timeout: 5_000 });
    expect((await ctx.transcribe('/a.wav', {}).promise).result).toBe('cpu');
    expect(JSON.parse(readFileSync(slow.choices, 'utf8'))).toMatchObject({ 'a.bin': { on: 'cpu' } });
    await ctx.release();
    // The next time it's loaded, it goes there at once.
    const again = await slow.engine.initWhisper({ filePath: '/m/a.bin' });
    expect(again.on).toBe('cpu');
    await again.release();
  });

  it('lets you speak while it times them', async () => {
    const { engine, log } = computer({ cards: [NVIDIA], gpuMs: 80, cpuMs: 80 });
    const ctx = await engine.initWhisper({ filePath: '/m/a.bin' });
    await ctx.transcribe('/a.wav', {}).promise;
    await new Promise((r) => setTimeout(r, 60));
    expect((await ctx.transcribe('/b.wav', {}).promise).result).toBe('NVIDIA GeForce RTX 4070');
    expect(log).toEqual([]);
    await ctx.release();
  });
});
