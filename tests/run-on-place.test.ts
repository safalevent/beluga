import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { decideTool } from '../src/agent/policy.js';
import type { TaskPlace } from '../src/core/board/task-places.js';
import { collectArtifacts, globToRegExp } from '../src/factory/artifacts.js';
import { type RunThereAsk, type RunThereDeps, ShortLived, runThere } from '../src/factory/run-there.js';
import type { ShellReply } from '../src/core/gateway/serve.js';
import type { MoveCaller } from '../src/machines/move-plan.js';
import { runSettingsBridge } from '../src/core/run-settings.js';
import { sendAndRunThere } from '../src/factory/run-there-here.js';
import { attachMachines } from '../src/machines/registry.js';
import { buildPlaces } from '../src/shared/places.js';
import { type RunOnPlaceDeps, ranWords, runOnPlace } from '../src/machines/run-on-place.js';

/** run_on_place (BLG-1668): a command on a factory or a computer of yours, its output and artifacts back here, nothing left there. */

const tmp = (name: string): string => mkdtempSync(path.join(os.tmpdir(), `run-on-place-${name}-`));
const factory: TaskPlace = { id: 'f'.repeat(16), name: 'lucebox', kind: 'factory', online: true, factoryId: 'f'.repeat(16) + '-key' };
const studio: TaskPlace = { id: 'mac-studio', name: 'Studio', kind: 'computer', online: true };

/** A place's side: a worktree folder with a test report in it, a run, and what was removed. */
function there(exec: (cwd: string) => Promise<ShellReply> = async () => ({ ok: true, exitCode: 0, output: '42 passed' })) {
  const dir = tmp('there');
  mkdirSync(path.join(dir, 'reports'), { recursive: true });
  writeFileSync(path.join(dir, 'reports', 'junit.xml'), '<testsuite tests="42"/>');
  writeFileSync(path.join(dir, '.env'), 'SECRET=1');
  const removed: string[] = [];
  const deps: RunThereDeps = {
    ready: async () => 'p-there',
    land: async () => 'ws-there',
    pathOf: () => dir,
    exec: (cwd) => exec(cwd),
    remove: async (id) => void removed.push(id),
    shortLived: new ShortLived(path.join(tmp('list'), 'run.json')),
  };
  return { deps, removed };
}

function here(place: { factoryRun?: RunOnPlaceDeps['factoryRun']; remote?: MoveCaller }) {
  const scratch = tmp('scratch');
  const local: MoveCaller = {
    call: async (method) => {
      if (method === 'workspaces.moveCheck') return { project: { name: 'app', origin: 'git@github.com:me/app.git' } };
      if (method === 'workspaces.movePack') return { token: '00000000-0000-4000-8000-000000000001', chunks: 1 };
      if (method === 'workspaces.moveChunk') return 'chunk';
      throw new Error(method);
    },
  };
  const deps: RunOnPlaceDeps = {
    places: { resolve: (w) => (w === 'lucebox' ? factory : w === 'Studio' ? studio : w === 'here' ? 'here' : undefined), names: () => ['here', 'lucebox', 'Studio'] },
    local,
    link: (_id, work) => work(place.remote ?? { call: async () => Promise.reject(new Error('no link')) }),
    factoryRun: place.factoryRun ?? (async () => Promise.reject(new Error('no factory'))),
    hereName: () => 'Kay’s Mac',
    scratchOf: () => scratch,
  };
  return { deps, scratch };
}

/** Your computer's daemon: it takes the package and runs machines.runThere. */
const computer = (deps: RunThereDeps): MoveCaller & { got: string[] } => {
  const got: string[] = [];
  return {
    got,
    call: async (method, ...args) => {
      got.push(method);
      if (method === 'workspaces.moveReceive') return undefined;
      if (method === 'machines.runThere') return runThere(deps, args[0] as RunThereAsk);
      throw new Error(method);
    },
  };
};

describe('run_on_place brings back output and artifacts', () => {
  it('on the factory', async () => {
    const t = there();
    const h = here({ factoryRun: (_f, _ws, command, o) => runThere(t.deps, { token: 't', project: { name: 'app' }, from: 'Kay’s Mac', command, ...o }) });
    const ran = await runOnPlace(h.deps, 'lucebox', 'w1', 'npm test', { artifacts: ['reports/*.xml', '.env'] });
    expect(ran.result).toMatchObject({ ok: true, exitCode: 0, output: '42 passed' });
    const saved = path.join(h.scratch, 'from-lucebox', 'reports', 'junit.xml');
    expect(ran.saved).toEqual([saved]);
    expect(readFileSync(saved, 'utf8')).toBe('<testsuite tests="42"/>');
    // Nothing left there; the secret never came.
    expect(t.removed).toEqual(['ws-there']);
    expect(ran.result.artifacts!.map((a) => a.path)).toEqual(['reports/junit.xml']);
    expect(ranWords(ran, 'npm test', path.dirname(h.scratch))).toContain(`Artifacts here: ${path.join(path.basename(h.scratch), 'from-lucebox', 'reports', 'junit.xml')}`);
  });

  it('on a paired computer', async () => {
    const t = there();
    const remote = computer(t.deps);
    const h = here({ remote });
    const ran = await runOnPlace(h.deps, 'Studio', 'w1', 'npm test', { artifacts: ['reports/**'] });
    expect(remote.got).toEqual(['workspaces.moveReceive', 'machines.runThere']);
    expect(ran.result.output).toBe('42 passed');
    expect(readFileSync(path.join(h.scratch, 'from-studio', 'reports', 'junit.xml'), 'utf8')).toContain('tests="42"');
    expect(t.removed).toEqual(['ws-there']);
    expect(t.deps.shortLived.list()).toEqual([]);
  });

  it('here, an unknown place or an offline one is a plain error', async () => {
    const h = here({});
    await expect(runOnPlace(h.deps, 'here', 'w1', 'ls')).rejects.toThrow(/this computer/);
    await expect(runOnPlace(h.deps, 'mars', 'w1', 'ls')).rejects.toThrow('There is no place called mars. Places: here, lucebox, Studio.');
  });
});

describe('run_options', () => {
  it('lists the factories you’re in and your computers, online and offline', () => {
    const factories = [{ id: 'a'.repeat(64), name: 'lucebox', online: true, version: '0.6.2' }, { id: 'b'.repeat(64), name: 'attic', online: false, version: '' }];
    const machines = [{ id: 'mac-studio', name: 'Studio', platform: 'macos' as const, pairedAt: 1, status: 'online' as const, skew: 'same' as const }];
    const session = { store: { getState: () => ({ models: [], factories }) }, host: { currentChannel: 'ws:w1' } };
    attachMachines(session, { list: () => machines, places: () => buildPlaces({ name: 'This Mac', platform: 'macos' }, machines, factories) } as never);
    expect(runSettingsBridge(session as never).options()).toMatchObject({
      places: [
        { name: 'Studio', kind: 'computer', state: 'online' },
        { name: 'lucebox', kind: 'factory', state: 'online', beluga: '0.6.2' },
        { name: 'attic', kind: 'factory', state: 'offline' },
      ],
    });
  });
});

describe('run_on_place on an older Beluga', () => {
  /** lucebox as an older one: it refuses what it doesn't know. */
  const onOlder = (answer: (ask: { artifacts?: unknown }) => unknown) => {
    const remote: MoveCaller = { call: async (method, ...args) => (method === 'factory.runThere' ? answer(args[3] as { artifacts?: unknown }) : undefined) };
    const h = here({ factoryRun: (f, ws, command, o) => sendAndRunThere({ local: h.deps.local, remote, place: 'Kay’s Mac', factoryName: 'lucebox' }, f, ws, command, o) });
    return h.deps;
  };

  it('says to update it when it can’t run commands, and passes any other error on', async () => {
    for (const refusal of ['Unknown method factory.runThere', 'That is done on the factory itself, not by a member.', 'Bad arguments for factory.runThere: Invalid string: must match pattern /^wt-[0-9a-f-]{12}$/']) {
      const deps = onOlder(() => Promise.reject(new Error(refusal)));
      await expect(runOnPlace(deps, 'lucebox', 'w1', 'npm test')).rejects.toThrow(/lucebox runs an older Beluga.*Update Beluga on lucebox/);
    }
    await expect(runOnPlace(onOlder(() => Promise.reject(new Error('disk full'))), 'lucebox', 'w1', 'npm test')).rejects.toThrow(/^disk full$/);
  });

  it('from before artifacts: runs the command all the same, and says the files didn’t come', async () => {
    const run = vi.fn((ask: { artifacts?: unknown }) => (ask.artifacts ? Promise.reject(new Error('Bad arguments for factory.runThere: Unrecognized key: "artifacts"')) : { ok: true, exitCode: 3, output: 'ran' }));
    const ran = await runOnPlace(onOlder(run), 'lucebox', 'w1', 'npm test', { artifacts: ['reports/**'] });
    expect(ran.result).toMatchObject({ exitCode: 3, output: 'ran', skipped: [{ path: 'reports/**' }] });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('run_on_place cleans up there', () => {
  it('after a timeout', async () => {
    const t = there(async () => ({ ok: true, timedOut: true, output: 'still running…' }));
    const h = here({ remote: computer(t.deps) });
    const ran = await runOnPlace(h.deps, 'Studio', 'w1', 'npm test', { timeoutSec: 5, artifacts: ['reports/*.xml'] });
    expect(ran.result.timedOut).toBe(true);
    expect(ran.saved).toHaveLength(1);
    expect(t.removed).toEqual(['ws-there']);
    expect(t.deps.shortLived.list()).toEqual([]);
  });

  it('after the link drops: the run there goes on and removes its worktree', async () => {
    const t = there();
    let run!: Promise<unknown>;
    const dropping: MoveCaller = {
      call: async (method, ...args) => {
        if (method === 'workspaces.moveReceive') return undefined;
        // The place got the ask and works on; the answer never reaches this computer.
        run = runThere(t.deps, args[0] as RunThereAsk);
        throw new Error('The link to Studio closed');
      },
    };
    const h = here({ remote: dropping });
    await expect(runOnPlace(h.deps, 'Studio', 'w1', 'npm test')).rejects.toThrow('closed');
    await run;
    expect(t.removed).toEqual(['ws-there']);
    expect(t.deps.shortLived.list()).toEqual([]);
  });

  it('a run cut off there (its command throws) still removes it', async () => {
    const t = there(async () => Promise.reject(new Error('shell died')));
    await expect(runThere(t.deps, { token: 't', project: { name: 'app' }, from: 'x', command: 'npm test' })).rejects.toThrow('shell died');
    expect(t.removed).toEqual(['ws-there']);
  });
});

describe('artifacts', () => {
  it('globs, caps and never outside the worktree', async () => {
    expect(globToRegExp('reports/*.xml').test('reports/a.xml')).toBe(true);
    expect(globToRegExp('reports/*.xml').test('reports/x/a.xml')).toBe(false);
    expect(globToRegExp('**/*.xml').test('a/b/c.xml')).toBe(true);
    expect(globToRegExp('coverage').test('coverage/lcov.info')).toBe(true);
    const t = there();
    await expect(collectArtifacts(t.deps.pathOf('x')!, ['../etc/passwd'])).rejects.toThrow(/inside the worktree/);
    const out = await collectArtifacts(t.deps.pathOf('x')!, ['reports/**'], { fileBytes: 5, totalBytes: 100, files: 10 });
    expect(out.files).toEqual([]);
    expect(out.skipped).toEqual([{ path: 'reports/junit.xml', why: 'over 1 KB' }]);
  });

  it('the tool is your run’s only, and never names a secret', () => {
    const ctx = { cwd: '/tmp', roots: [], autoEdit: false };
    expect(decideTool('mcp__beluga__run_on_place', { place: 'lucebox', command: 'npm test', artifacts: ['reports/**'] }, { ...ctx, yourRun: true })).toBe('allow');
    expect(decideTool('mcp__beluga__run_on_place', { place: 'lucebox', command: 'npm test', artifacts: ['.env'] }, { ...ctx, yourRun: true })).toBe('deny');
    expect(decideTool('mcp__beluga__run_on_place', { place: 'lucebox', command: 'npm test' }, ctx)).toBe('deny');
  });
});
