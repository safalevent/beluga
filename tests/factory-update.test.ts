import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FactoryUpdateHere, type UpdatePorts } from '../src/factory/update-here.js';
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
    running: () => 0,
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

  it('shows the command when Beluga there is in a folder only the administrator may change', async () => {
    const f = factory({ writable: () => false });
    const data = Buffer.from('abc');
    const sha256 = createHash('sha256').update(data).digest('hex');
    const { id } = (await f.here.step({ kind: 'begin', name: 'beluga-server-pre-linux-x64.tar.gz', size: 3, sha256, installer: 'x' })) as { id: string };
    await f.here.step({ kind: 'chunk', id, offset: 0, data: data.toString('base64') });
    const s = await f.here.step({ kind: 'finish', id });
    expect(s).toMatchObject({ state: 'needsSudo' });
    expect((s as { command: string }).command).toMatch(/^sudo env BELUGA_CHANNEL=pre .* sh '.*install\.sh' '.*beluga-server-pre-linux-x64\.tar\.gz'$/);
    expect(f.ran).toEqual([]);
  });

  it('waits for runs going on, and knows a server file’s name', async () => {
    const f = factory({ running: () => 2 });
    expect(await f.here.step({ kind: 'stable' })).toMatchObject({ state: 'failed', words: expect.stringContaining('2 runs go on') });
    expect(buildOf('beluga-server-linux-x64.tar.gz')).toEqual({ channel: 'stable', arch: 'x64' });
    expect(buildOf('beluga-server-darwin-arm64.tar.gz')).toBeUndefined();
  });
});
