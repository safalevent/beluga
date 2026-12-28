import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { answerArtifacts, bringLater } from '../src/factory/artifact-pieces.js';
import { useFactoryNet } from './factory-net.js';

/** Artifacts bigger than one message on a link may be (BLG-1781), over real links on a test network. */

const net = useFactoryNet();
const MB = 1024 * 1024;
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const ONE = { 'a.bin': 10 * MB };
const SEVERAL = { 'a.bin': 10 * MB, 'b.bin': 10 * MB, 'c.bin': 4 * MB, 'd.bin': 1 * MB };

describe('artifacts bigger than a link’s message limit', () => {

  it('that don’t come over leave the output and what did come, and say why', async () => {
    const file = (name: string, size: number) => ({ path: name, data: randomBytes(size).toString('base64'), size });
    const answer = { ok: true, output: 'built', ...answerArtifacts({ files: [file('big', 3 * MB), file('small', 10)], skipped: [{ path: '.env', why: 'a secret' }] }, () => ({ token: 't', chunks: 2 })) };
    // An older Beluga reads only this: what fits, and why the rest isn't there.
    expect(answer.artifacts!.map((a) => a.path)).toEqual(['small']);
    expect(answer.skipped).toContainEqual({ path: 'big', why: expect.stringContaining('update it') });
    const got = await bringLater({ call: async () => Promise.reject(new Error('the link dropped')) }, answer);
    expect(got).toMatchObject({ output: 'built', artifacts: [{ path: 'small' }], skipped: [{ path: '.env' }, { path: 'big', why: 'it didn’t come over: the link dropped' }] });
    expect(got.later).toBeUndefined();
  });
});
