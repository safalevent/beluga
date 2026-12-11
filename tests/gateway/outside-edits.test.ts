import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Node, node, task } from './helpers.js';

/** A friend's task that wants to edit outside your shared folders asks you (BLG-1244). */

let net: Crowd;
let repo: string;
beforeAll(async () => {
  net = await crowd();
  repo = mkdtempSync(path.join(os.tmpdir(), 'gw-outside-'));
  mkdirSync(path.join(repo, '.git'));
}, 30_000);
afterAll(async () => {
  await net?.close();
  rmSync(repo, { recursive: true, force: true });
});

async function pair(a: string, b: string): Promise<[Node, Node]> {
  const x = await node(net, a);
  const y = await node(net, b);
  await befriend(x.person, y.person);
  return [x, y];
}

describe('a friend’s task editing outside your shared folders', () => {
  it('is told your setting, asks with its own card, and Always covers that repository for that friend', async () => {
    const [kay, bob] = await pair('outA1', 'outA2');
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'trusted');
    const allowed: boolean[] = [];
    bob.claude.answer = async (input) => {
      expect(input.outsideEdits).toBe('ask');
      allowed.push(await input.canUseTool('Edit', { file_path: path.join(repo, 'README.md') }));
      allowed.push(await input.canUseTool('Write', { file_path: path.join(repo, 'docs', 'new.md') }));
      return 'ok';
    };
    const t = kay.gw.ask({ person: 'outA2', ask: 'update the README', by: 'agent' });
    await settle(() => bob.approvals.some((p) => p.kind === 'tool'));
    const card = bob.approvals.find((p) => p.kind === 'tool')!;
    expect(card.title).toContain(`edit README.md in ${path.basename(repo)}, outside your shared folders`);
    card.answer('always');
    await settle(() => task(kay, t.id)?.state === 'done');
    expect(allowed).toEqual([true, true]);
    expect(bob.approvals.filter((p) => p.kind === 'tool')).toHaveLength(1);
  }, 60_000);

  it('Never in Settings: the run is told, so the edit stays refused', async () => {
    const [kay, bob] = await pair('outB1', 'outB2');
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'trusted');
    bob.store.dispatch({ type: 'prefs', prefs: { outsideEdits: 'never' } });
    let told: string | undefined;
    bob.claude.answer = async (input) => ((told = input.outsideEdits), 'ok');
    const t = kay.gw.ask({ person: 'outB2', ask: 'update the README', by: 'agent' });
    await settle(() => bob.approvals.length > 0 || task(kay, t.id)?.state === 'done');
    bob.approvals.find((p) => p.kind === 'request')?.answer('yes');
    await settle(() => task(kay, t.id)?.state === 'done');
    expect(told).toBe('never');
  }, 60_000);
});
