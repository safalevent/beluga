import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { VoiceGpu, type VoiceGpuPin } from '../src/core/voice-gpu.js';

/** Graphics card support for the voice models: a download you ask for, checked against the build's pin. */
describe('graphics card support for voice', () => {
  const setup = () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'beluga-gpu-'));
    mkdirSync(path.join(tmp, 'package'));
    writeFileSync(path.join(tmp, 'package', 'index.node'), 'vulkan');
    execFileSync('tar', ['-czf', 'p.tgz', 'package'], { cwd: tmp });
    const tgz = path.join(tmp, 'p.tgz');
    const pin: VoiceGpuPin = { name: '@fugood/node-whisper-linux-x64-vulkan', version: '1.2.0', url: 'https://registry.npmjs.org/p.tgz', integrity: `sha512-${createHash('sha512').update(readFileSync(tgz)).digest('base64')}` };
    const dir = path.join(tmp, 'gpu');
    const gpu = (over: Partial<VoiceGpuPin> = {}, card = true) => new VoiceGpu(() => dir, async (_u, to) => copyFileSync(tgz, to), { ...pin, ...over }, () => card);
    return { dir, gpu };
  };

  it('is used only once you got it, and a Beluga update brings its new version', async () => {
    const { dir, gpu } = setup();
    const g = gpu();
    expect([g.use(), g.view()?.ready, g.outdated()]).toEqual([undefined, false, false]);
    await g.get();
    expect(g.view()).toMatchObject({ ready: true });
    expect(existsSync(path.join(g.use()!.modules!, '@fugood/node-whisper-linux-x64-vulkan/index.node'))).toBe(true);
    const next = gpu({ version: '1.3.0' });
    expect([next.use(), next.outdated()]).toEqual([undefined, true]);
    await next.get();
    expect(readdirSync(dir)).toEqual(['1.3.0']);
  });

  it('refuses a download that isn’t the pinned one, and says so', async () => {
    const { dir, gpu } = setup();
    const g = gpu({ integrity: 'sha512-other' });
    await expect(g.get()).rejects.toThrow(/didn’t match/);
    expect(g.use()).toBeUndefined();
    expect(g.view()).toMatchObject({ ready: false, error: expect.stringMatching(/didn’t match/) });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('isn’t offered without a graphics card', () => {
    expect(setup().gpu({}, false).view()).toBeUndefined();
  });
});
