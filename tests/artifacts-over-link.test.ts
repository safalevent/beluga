import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaskPlace } from '../src/core/board/task-places.js';
import { worktreeMover } from '../src/core/worktree-move.js';
import { deviceId } from '../src/companion/devices.js';
import { answerArtifacts, bringLater } from '../src/factory/artifact-pieces.js';
import { ShortLived, runThere } from '../src/factory/run-there.js';
import { sendAndRunThere } from '../src/factory/run-there-here.js';
import { MAX_LINK_BYTES } from '../src/ipc/link-limits.js';
import type { MoveCaller } from '../src/machines/move-plan.js';
import { ownDevicesPort } from '../src/machines/own-devices.js';
import { runOnPlace } from '../src/machines/run-on-place.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/** Artifacts bigger than one message on a link may be (BLG-1781), over real links on a test network. */

const net = useFactoryNet();
type Install = Awaited<ReturnType<typeof net.install>>;
const MB = 1024 * 1024;
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'over-link-'));
  dirs.push(d);
  return d;
};

/** The place's run, answered over its link by `workspaces.branches` (this network's daemons have no projects to get ready). */
function runsThere(box: Install, answer: () => Promise<unknown>): void {
  Object.assign(box.session, { workspaces: { branches: answer } });
}
const asRun = (link: MoveCaller): MoveCaller => ({
  call: (method, ...args) => (method === 'workspaces.moveReceive' ? Promise.resolve() : /runThere$/.test(method) ? link.call('workspaces.branches', 'p') : link.call(method, ...args)),
});

async function factoryLink(): Promise<{ box: Install; use: <T>(work: (link: MoveCaller) => Promise<T>) => Promise<T>; links: () => number | undefined }> {
  const box = await net.install('build-box', { factory: true });
  // The first one in is its admin: a member proves what a member may do.
  const admin = await net.install('Alice');
  await admin.machines.joinFactory((await box.factory!.invite()).link);
  const app = await net.install('Bob');
  await app.machines.joinFactory((await box.factory!.invite()).code);
  const id = deviceId(app.machines.factories()[0]!.cert);
  return { box, use: (work) => work({ call: (method, ...args) => app.machines.callFactory(id, method, args, 60_000) }), links: () => app.machines.factoryLinkStats(id)?.links };
}

async function computerLink(): Promise<{ box: Install; use: <T>(work: (link: MoveCaller) => Promise<T>) => Promise<T> }> {
  const box = await net.install('mini');
  const app = await net.install('MacBook');
  await app.machines.joinStart((await box.machines.pairStart()).link);
  const { id } = await app.machines.joinApprove();
  await waitFor(() => box.machines.pairStatus().last?.kind === 'joined', 10_000);
  return { box, use: (work) => ownDevicesPort(app.machines, { version: '0.9.0' }).link!(id, work) };
}

async function bringsBack(kind: TaskPlace['kind'], box: Install, use: <T>(work: (link: MoveCaller) => Promise<T>) => Promise<T>, sizes: Readonly<Record<string, number>>): Promise<void> {
  const tree = tmp();
  const made = Object.entries(sizes).map(([name, size]) => ({ name, bytes: randomBytes(size) }));
  for (const f of made) writeFileSync(path.join(tree, f.name), f.bytes);
  const scratch = tmp();
  runsThere(box, () =>
    runThere(
      {
        ready: async () => 'p',
        land: async () => 'ws',
        pathOf: () => tree,
        exec: async () => ({ ok: true, exitCode: 0, output: 'built' }),
        remove: async () => undefined,
        shortLived: new ShortLived(path.join(scratch, 'run.json')),
        hold: (pkg) => worktreeMover(box.store, (box.session as never as { workspaces: never }).workspaces).sendPackage(pkg, 'It'),
      },
      { token: 't', project: { name: 'app' }, from: 'x', command: 'make', artifacts: ['*.bin'] },
    ),
  );
  const local: MoveCaller = { call: async (method) => (method === 'workspaces.moveCheck' ? { project: { name: 'app', origin: 'o' } } : method === 'workspaces.movePack' ? { token: 't', chunks: 1 } : 'chunk') };
  const place: TaskPlace = { id: 'there', name: 'there', kind, online: true, ...(kind === 'factory' ? { factoryId: 'f' } : {}) };
  const ran = await runOnPlace(
    {
      places: { resolve: () => place, names: () => ['there'] },
      local,
      link: (_id, work) => use((link) => work(asRun(link))),
      factoryRun: (f, ws, command, o) => use((link) => sendAndRunThere({ local, remote: asRun(link), place: 'x', factoryName: 'there' }, f, ws, command, o)),
      hereName: () => 'x',
      scratchOf: () => scratch,
    },
    'there',
    'w1',
    'make',
    { artifacts: ['*.bin'] },
  );
  expect(ran.result).toMatchObject({ ok: true, output: 'built' });
  expect(ran.result.skipped).toBeUndefined();
  expect(ran.saved).toHaveLength(made.length);
  for (const f of made) expect(readFileSync(path.join(scratch, 'from-there', f.name)).equals(f.bytes)).toBe(true);
}

const ONE = { 'a.bin': 10 * MB };
const SEVERAL = { 'a.bin': 10 * MB, 'b.bin': 10 * MB, 'c.bin': 4 * MB, 'd.bin': 1 * MB };

/** An answer past the limit fails its own call; one waiting beside it, and one after it, are answered on the same link. */
async function onlyItsOwnCall(box: Install, link: MoveCaller, bytes: number): Promise<void> {
  let n = 0;
  runsThere(box, async () => {
    if (n++ === 0) return randomBytes(bytes / 2).toString('hex');
    await new Promise((r) => setTimeout(r, 300));
    return ['main'];
  });
  const big = link.call('workspaces.branches', 'p');
  const beside = link.call('workspaces.branches', 'p');
  await expect(big).rejects.toThrow(/too big for the link .*was done there/);
  expect(await beside).toEqual(['main']);
  expect(await link.call('workspaces.branches', 'p')).toEqual(['main']);
}

describe('artifacts bigger than a link’s message limit', () => {
  it('come back from a factory, and an answer that is too big fails only its own call', async () => {
    expect(ONE['a.bin']).toBeGreaterThan(MAX_LINK_BYTES);
    const { box, use, links } = await factoryLink();
    const before = links();
    await bringsBack('factory', box, use, ONE);
    await bringsBack('factory', box, use, SEVERAL);
    await use((link) => onlyItsOwnCall(box, link, 5 * MB));
    await use((link) => onlyItsOwnCall(box, link, 9 * MB));
    expect(links()).toBe(before ?? 1);
  }, 90_000);

  it('come back from a computer, and an answer that is too big fails only its own call', async () => {
    const { box, use } = await computerLink();
    await bringsBack('computer', box, use, ONE);
    await bringsBack('computer', box, use, SEVERAL);
    await use((link) => onlyItsOwnCall(box, link, 9 * MB));
  }, 90_000);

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
