import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  feedProgress,
  instrumentSetup,
  setupSteps,
  singleUnits,
  startProgress,
  withoutMarks,
} from '../src/shared/setup-progress.js';
import { installsAlone, planSetup } from '../src/workspaces/setup-plan.js';
import { SetupRuns, setupStatusWords } from '../src/core/setup-runs.js';
import type { SetupRun } from '../src/core/work-store.js';

const BELUGA = 'npm ci && npm ci --prefix packages/companion && npm ci --prefix packages/mac && npm install --prefix packages/mailbox';

describe('a setup command’s steps (BLG-1457)', () => {
  it('splits at the top-level && only, quotes and brackets respected', () => {
    expect(setupSteps(BELUGA)).toEqual(['npm ci', 'npm ci --prefix packages/companion', 'npm ci --prefix packages/mac', 'npm install --prefix packages/mailbox']);
    expect(setupSteps(`echo 'a && b' && (cd app && npm i) && make`)).toEqual([`echo 'a && b'`, '(cd app && npm i)', 'make']);
    // An order that can't be shown step by step stays one step.
    expect(setupSteps('npm ci || yarn && make')).toEqual(['npm ci || yarn && make']);
    expect(setupSteps('npm ci; make')).toEqual(['npm ci; make']);
    expect(setupSteps('pnpm install')).toEqual(['pnpm install']);
  });

  // Markers go in only where the setup runs in a POSIX shell (setupScript); these run /bin/sh.
  it.skipIf(process.platform === 'win32')('runs in sh as written, and its markers say each step as it starts', async () => {
    const script = instrumentSetup(singleUnits(['echo one', 'echo two', 'echo three']));
    const out = await sh(script);
    let p = startProgress('echo one && echo two && echo three', 0);
    for (const ch of out.match(/[\s\S]{1,7}/g) ?? []) p = feedProgress(p, ch);
    expect(p).toMatchObject({ step: 3, tail: ['one', 'two', 'three'] });
    expect(withoutMarks(out)).toBe('one\ntwo\nthree\n');
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const repo = (packages: Record<string, object>): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'setup-plan-'));
  dirs.push(dir);
  for (const [rel, pkg] of Object.entries(packages)) {
    mkdirSync(path.join(dir, rel), { recursive: true });
    writeFileSync(path.join(dir, rel, 'package.json'), JSON.stringify(pkg));
  }
  return dir;
};

describe('installs at once', () => {
  it('runs sub-package npm installs that stand alone together, after the root one', () => {
    const dir = repo({ '.': { workspaces: ['x'] }, 'packages/companion': {}, 'packages/mac': { dependencies: { react: '^19' } }, 'packages/mailbox': {} });
    expect(planSetup(BELUGA, dir)).toEqual([
      { from: 1, to: 1, commands: ['npm ci'] },
      { from: 2, to: 4, commands: ['npm ci --prefix packages/companion', 'npm ci --prefix packages/mac', 'npm install --prefix packages/mailbox'] },
    ]);
  });

  it('keeps one after the other what may depend on another: a local dependency, nesting, a missing package, anything else between', () => {
    const dir = repo({ 'packages/a': { dependencies: { b: 'file:../b' } }, 'packages/b': {}, 'packages/c': {}, 'packages/c/d': {} });
    expect(installsAlone(dir, 'packages/a')).toBe(false);
    expect(installsAlone(dir, 'packages/b')).toBe(true);
    expect(installsAlone(dir, 'packages/zzz')).toBe(false);
    const units = planSetup('npm ci --prefix packages/a && npm ci --prefix packages/b && npm ci --prefix packages/c && npm ci --prefix packages/c/d && node x.mjs && npm ci --prefix packages/b', dir);
    expect(units.map((u) => [u.from, u.to])).toEqual([[1, 1], [2, 3], [4, 4], [5, 5], [6, 6]]);
  });

  it.skipIf(process.platform === 'win32')('waits for every install it started, and fails when one did (after the others end)', async () => {
    const dir = repo({});
    const marker = path.join(dir, 'slow-ended');
    const units = [{ from: 1, to: 2, commands: ['exit 3', `sleep 0.2 && touch '${marker}'`] }];
    const failed = await sh(`${instrumentSetup(units)} && echo after`, true);
    expect(failed.code).not.toBe(0);
    expect(failed.out).not.toContain('after');
    expect(readFileSync(marker, 'utf8')).toBe('');
    const ok = await sh(`${instrumentSetup([{ from: 1, to: 2, commands: ['echo a', 'echo b'] }])} && echo after`, true);
    expect(ok.code).toBe(0);
    expect(withoutMarks(ok.out).split('\n').filter(Boolean).sort()).toEqual(['a', 'after', 'b']);
  });
});

describe('a worktree’s setup in the background', () => {
  const runs = () => {
    const state: Record<string, SetupRun> = {};
    const timers: Array<() => void> = [];
    const setup = new SetupRuns({
      get: (id) => state[id],
      set: (id, run) => {
        if (run) state[id] = run;
        else delete state[id];
        setup.changed(id);
      },
      now: () => 10_000,
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => undefined,
    });
    return { state, setup, tick: () => timers.splice(0).forEach((t) => t()) };
  };

  it('wait returns when setup ends, or says it is still running when time is up', async () => {
    const { state, setup } = runs();
    expect(await setup.wait('none', 1000)).toBe(false);
    state.ws2 = { status: 'running', command: 'npm ci' };
    expect(await setup.wait('ws2', 10)).toBe(true);
    const waiting = setup.wait('ws2', 60_000);
    state.ws2 = { status: 'failed', command: 'npm ci', detail: 'exit code 1' };
    setup.changed('ws2');
    expect(await waiting).toBe(false);
    expect(setupStatusWords(state.ws2, 0, false)).toBe('Setup failed: `npm ci` exit code 1. Install what your task needs yourself.');
  });
});

function sh(script: string, withCode: true): Promise<{ code: number; out: string }>;
function sh(script: string): Promise<string>;
function sh(script: string, withCode?: boolean): Promise<string | { code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', script], (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve(withCode ? { code, out: stdout } : stdout);
    });
  });
}
