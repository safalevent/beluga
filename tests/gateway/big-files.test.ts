import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Store, initialState } from '../../src/core/store.js';
import { type AskAnswer, TransferRegistry } from '../../src/core/transfer/registry.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { node, task } from './helpers.js';

/** get_file past the old 32 MB limit (BLG-1294): asked first, then one whole file, or a clear decline. */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

const MB = 1024 ** 2;

/** Wait for a slow condition (a big file over a local DHT takes longer than settle's few seconds). */
async function until(ok: () => boolean, ms: number, where: () => string): Promise<void> {
  const start = Date.now();
  while (!ok()) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${where()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function people(answer: AskAnswer) {
  const asked: string[] = [];
  const transfers = new TransferRegistry({
    store: new Store(initialState('room')),
    dir: mkdtempSync(path.join(os.tmpdir(), 'blg-gw-transfers-')),
    askUser: async (_info, title) => {
      asked.push(title);
      return answer;
    },
    free: async () => 1e13,
  });
  const shared = mkdtempSync(path.join(os.tmpdir(), 'blg-gw-shared-'));
  const kay = await node(net, `kay${answer}`, { transfers });
  const bob = await node(net, `bob${answer}`, {
    loadCaps: () => ({ folders: [shared] }),
  });
  await befriend(kay.person, bob.person);
  kay.trust(bob.id, 'trusted');
  bob.trust(kay.id, 'trusted');
  return { kay, bob, shared, asked };
}

describe('get_file over the old limit (BLG-1294)', () => {
  it('a 40 MB build zip: you are asked once, then it arrives whole with its SHA-256', async () => {
    const { kay, bob, shared, asked } = await people('yes');
    const file = path.join(shared, 'BotCooksalot-mac.zip');
    writeFileSync(file, randomBytes(40 * MB));
    const t = kay.gw.ask({
      person: bob.name,
      kind: 'file',
      ask: '',
      path: file,
      by: 'agent',
    });
    await until(
      () => task(kay, t.id)?.state === 'done',
      150_000,
      () => JSON.stringify(task(kay, t.id)?.incoming) + ' ' + task(kay, t.id)?.state,
    );
    expect(asked).toEqual([`${bob.name} wants to send you BotCooksalot-mac.zip (40 MB). Allow?`]);
    const got = task(kay, t.id)!.result!.files[0]!;
    const sha = (f: string): string => createHash('sha256').update(readFileSync(f)).digest('hex');
    expect(got.size).toBe(40 * MB);
    expect(sha(got.path!)).toBe(sha(file));
  }, 180_000);

  it('Decline: the agent gets a clear "declined", and no file', async () => {
    const { kay, bob, shared } = await people('no');
    const file = path.join(shared, 'big.bin');
    writeFileSync(file, randomBytes(33 * MB));
    const t = kay.gw.ask({
      person: bob.name,
      kind: 'file',
      ask: '',
      path: file,
      by: 'agent',
    });
    await settle(() => task(kay, t.id)?.state === 'done' || task(kay, t.id)?.state === 'failed');
    const result = task(kay, t.id)!.result!;
    expect(result.files[0]!.path).toBeUndefined();
    expect(result.problems?.join('\n')).toMatch(/big\.bin didn't arrive: Declined/);
  }, 90_000);
});
