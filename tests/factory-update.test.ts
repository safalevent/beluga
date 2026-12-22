import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FactoryUpdateHere, type UpdatePorts } from '../src/factory/update-here.js';
import { latestRelease, newer, releaseOf } from '../src/factory/release-check.js';
import { sendBuild, sendingTo, serverBuilds } from '../src/factory/update-send.js';
import { UpdateStep, buildOf } from '../src/shared/factory-update.js';

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-update-'));

function factory(over: Partial<UpdatePorts> = {}): { here: FactoryUpdateHere; ran: string[][]; held: (string | undefined)[]; ports: UpdatePorts } {
  const ran: string[][] = [];
  const held: (string | undefined)[] = [];
  const ports: UpdatePorts = {
    dir: tmp(),
    serverRoot: '/home/beluga/.beluga-pre/server',
    version: '1.0.0',
    channel: 'pre',
    writable: () => true,
    running: async () => [],
    latest: async () => '1.1.0',
    hold: (why) => void held.push(why),
    detached: (cmd, args, env) => void ran.push([cmd, ...args, `${env.BELUGA_CHANNEL}`, `${env.BELUGA_HOME}`]),
    ...over,
  };
  return { here: new FactoryUpdateHere(ports), ran, held, ports };
}

/** A build:pre folder: the server file and install.sh beside it. */
function buildFolder(bytes: Buffer): string {
  const root = tmp();
  mkdirSync(path.join(root, 'pre-out'));
  writeFileSync(path.join(root, 'pre-out', 'beluga-server-pre-linux-arm64.tar.gz'), bytes);
  writeFileSync(path.join(root, 'pre-out', 'install.sh'), '#!/bin/sh\necho installing\n');
  return root;
}

const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('updating a factory to the latest release', () => {
  it('installs only a newer release, and nothing when GitHub doesn’t answer', async () => {
    const same = factory({ channel: 'stable', version: '0.6.2+mac.3.15.0', latest: async () => '3.15.0' });
    expect(await same.here.step({ kind: 'stable' })).toMatchObject({ state: 'idle', newer: false });
    const offline = factory({ channel: 'stable', latest: async () => undefined });
    expect(await offline.here.step({ kind: 'stable' })).toMatchObject({ state: 'failed' });
    expect([...same.ran, ...offline.ran, ...same.held, ...offline.held]).toEqual([]);
    const f = factory({ channel: 'stable', version: '0.6.2+mac.3.15.0', latest: async () => '3.16.0' });
    // Two clicks (or a click and the automatic one) start it once.
    await Promise.all([f.here.step({ kind: 'stable' }), f.here.step({ kind: 'stable' })]);
    expect(f.ran).toHaveLength(1);
    expect(f.ran[0]!.slice(0, 2)).toEqual([path.join('/home/beluga/.beluga-pre/server', 'bin', 'beluga'), 'update']);
    expect(f.here.status().state).toBe('restarting');
  });

  it('says why when the version from before came back', async () => {
    const f = factory({ channel: 'stable' });
    await f.here.step({ kind: 'stable' });
    const log = path.join(f.ports.dir, 'update.log');
    writeFileSync(log, 'Downloading…\nBeluga could not be installed: the new version didn\'t start, so the version from before is back.\n');
    writeFileSync(`${log}.exit`, '1\n');
    expect(new FactoryUpdateHere(f.ports).status()).toMatchObject({ state: 'failed', version: '1.0.0', words: expect.stringContaining('the version from before is back') });
  });

  it('reads versions and tags, and waits until a release has this computer’s file', async () => {
    expect([releaseOf('0.6.2+mac.3.15.0'), releaseOf('v3.15.0-mac'), releaseOf('unknown')]).toEqual(['3.15.0', '3.15.0', undefined]);
    expect([newer('3.15.0', '3.14.159'), newer('3.15.0', '3.15.0'), newer('3.9.0', '3.15.0')]).toEqual([true, false, false]);
    const github = (names: string[]) => async () => ({ ok: true, json: async () => ({ tag_name: 'v3.16.0-mac', assets: names.map((name) => ({ name })) }) });
    expect(await latestRelease('linux', 'x64', github(['install.sh', 'beluga-server-linux-arm64.tar.gz']))).toBeUndefined();
    expect(await latestRelease('linux', 'x64', github(['install.sh', 'beluga-server-linux-x64.tar.gz']))).toBe('3.16.0');
  });
});

describe('updating a factory from the admin’s Mac', () => {
  it('sends a build:pre file in pieces; the factory checks it, installs it for its own user and restarts', async () => {
    const bytes = Buffer.alloc(1_300_000, 7);
    const root = buildFolder(bytes);
    const builds = serverBuilds([root, root]);
    expect(builds).toHaveLength(1);
    expect(builds[0]).toMatchObject({ channel: 'pre', arch: 'arm64', size: bytes.length });
    const f = factory();
    // Every step crosses the link as the API reads it.
    const call = (step: UpdateStep): Promise<unknown> => f.here.step(UpdateStep.parse(JSON.parse(JSON.stringify(step))));
    expect(sendBuild('fac', builds[0]!.path, builds, call).state).toBe('sending');
    await until(() => sendingTo('fac') === undefined);
    const dir = path.join(f.ports.dir, 'updates');
    const [id] = (await import('node:fs')).readdirSync(dir);
    expect(createHash('sha256').update(readFileSync(path.join(dir, id!, 'beluga-server-pre-linux-arm64.tar.gz'))).digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(f.ran[0]!.slice(0, 1)).toEqual(['sh']);
    expect(f.ran[0]!.slice(-2)).toEqual(['pre', '/home/beluga/.beluga-pre']);
    expect(f.held[0]).toContain('updating');
    expect(f.here.status().state).toBe('restarting');
    // The Beluga that starts after the restart says it took.
    const after = new FactoryUpdateHere({ ...f.ports, version: '1.1.0' });
    expect(after.status()).toMatchObject({ state: 'done', version: '1.1.0', from: '1.0.0' });
  });

  it('refuses a file that changed on the way, and a file not built here', async () => {
    const f = factory();
    const { id } = (await f.here.step({ kind: 'begin', name: 'beluga-server-pre-linux-x64.tar.gz', size: 3, sha256: '0'.repeat(64), installer: 'x' })) as { id: string };
    await f.here.step({ kind: 'chunk', id, offset: 0, data: Buffer.from('abc').toString('base64') });
    expect(await f.here.step({ kind: 'finish', id })).toMatchObject({ state: 'failed' });
    expect(f.ran).toEqual([]);
    expect(() => sendBuild('fac2', '/etc/passwd', [], async () => undefined)).toThrow(/isn’t a server build/);
  });

  it('waits for runs going on, and knows a server file’s name', async () => {
    const f = factory({ channel: 'stable', running: async () => ['2 agents working'] });
    expect(await f.here.step({ kind: 'stable' })).toMatchObject({ state: 'failed', words: expect.stringContaining('2 agents working') });
    // New work isn't left waiting.
    expect(f.held.at(-1)).toBeUndefined();
    expect(f.ran).toEqual([]);
    expect(buildOf('beluga-server-linux-x64.tar.gz')).toEqual({ channel: 'stable', arch: 'x64' });
    expect(buildOf('beluga-server-darwin-arm64.tar.gz')).toBeUndefined();
  });
});
