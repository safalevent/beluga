import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandTimes, commandKey, commandShape, estimateOf, projectOf, withRun } from '../src/core/command-times.js';
import { commandEta } from '../src/shared/command-eta.js';
import type { StepRecord } from '../src/shared/steps.js';

const MIN = 60_000;

describe('commandKey', () => {
  it('treats small changes in how a command is run as the same command', () => {
    const base = commandKey('npm test', '/w/a');
    expect(commandKey('cd /w/b && npm test 2>&1 | tail -20', '/w/b')).toBe(base);
    expect(commandKey('CI=1 npm test > /tmp/out.log', '/w/a')).toBe(base);
    const wait = (n: number): string | undefined => commandKey(`until grep -q "^exit " /tmp/onb-full-tests${n}.log; do sleep 5; done; tail -1 /tmp/onb-full-tests${n}.log; grep -E "^ℹ (tests|pass|fail)" /tmp/x.log | tail -3`, '/w');
    expect(wait(3)).toBe(wait(4));
  });

  it('keeps commands that run different things apart', () => {
    expect(commandKey('npx vitest run tests/a.test.ts')).not.toBe(commandKey('npx vitest run'));
    expect(commandKey('npm run build')).not.toBe(commandKey('npm test'));
    expect(commandKey('   ')).toBeUndefined();
  });
});

describe('estimates', () => {
  const now = 100 * 24 * 3_600_000;
  it('remembers a command only once it is slow, then counts its slower runs', () => {
    expect(withRun([], 30_000, now)).toBeUndefined();
    const first = withRun([], 2 * MIN, now)!;
    expect(withRun(first, 40_000, now)).toHaveLength(2);
    expect(withRun(first, 3_000, now)).toBeUndefined();
  });

  it('drops old runs only when two new ones agree the command changed', () => {
    const old = [{ at: 0, ms: 2 * MIN }, { at: 1, ms: 2 * MIN }];
    const odd = withRun(old, 8 * MIN, now)!;
    expect(odd).toHaveLength(3);
    const changed = withRun(odd, 7 * MIN, now)!;
    expect(changed.map((x) => x.ms)).toEqual([8 * MIN, 7 * MIN]);
  });

  it('gives the median of recent runs, and nothing for old, quick or unsteady ones', () => {
    expect(estimateOf([{ at: now, ms: 3 * MIN }, { at: now, ms: 2 * MIN }, { at: now, ms: 5 * MIN }], now)?.ms).toBe(3 * MIN);
    expect(estimateOf([{ at: now - 30 * 24 * 3_600_000, ms: 3 * MIN }], now)?.ms).toBe(3 * MIN);
    expect(estimateOf([{ at: now - 200 * 24 * 3_600_000, ms: 3 * MIN }], now)).toBeUndefined();
    expect(estimateOf([{ at: now, ms: 40_000 }], now)).toBeUndefined();
    expect(estimateOf([{ at: now, ms: MIN }, { at: now, ms: MIN }, { at: now, ms: 9 * MIN }], now)).toBeUndefined();
  });
});

describe('CommandTimes', () => {
  const step = (over: Partial<StepRecord>): StepRecord => ({ id: 't1', kind: 'tool', tool: 'Bash', title: 'npm test', status: 'running', startedAt: 0, input: { command: 'npm test' }, ...over });

  it('puts the usual time on the next run, in any worktree of the project, and not on background ones', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ct-'));
    mkdirSync(path.join(root, 'repo', '.git', 'worktrees', 'w1'), { recursive: true });
    const wt = path.join(root, 'w1');
    mkdirSync(wt);
    writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(root, 'repo', '.git', 'worktrees', 'w1')}\n`);
    expect(projectOf(wt)).toBe(path.join(root, 'repo'));

    const file = path.join(root, 'times.json');
    const times = new CommandTimes({ file, now: () => 5 * MIN });
    times.observe(step({ status: 'done', durationMs: 2 * MIN, output: 'ok' }), path.join(root, 'repo'));
    const next = times.observe(step({ id: 't2' }), wt);
    expect(next.estimate?.ms).toBe(2 * MIN);
    expect(times.observe(step({ id: 't3', input: { command: 'npm test', run_in_background: true } }), wt).estimate).toBeUndefined();
    // A stopped run isn't a time.
    times.observe(step({ id: 't2', status: 'error', isError: true, durationMs: 5_000, output: 'Stopped before it finished' }), wt);
    times.flush();
    expect(new CommandTimes({ file, now: () => 5 * MIN }).estimate(wt, 'npm test')?.runs).toBe(1);
  });
});

describe('waits', () => {
  it('takes a plain sleep out of the time kept and adds it back exactly', () => {
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', 'sleep 240; ./render.sh', 6 * MIN);
    expect(times.estimate('/w', './render.sh')?.ms).toBe(2 * MIN);
    const next = times.estimate('/w', 'sleep 30; ./render.sh');
    expect(next).toMatchObject({ ms: 2 * MIN + 30_000, sleepMs: 30_000, runs: 1 });
    expect(commandEta(next!, 0).why).toContain('a 30s sleep, plus the rest from the last run');
    // A sleep alone is known without any runs, once it is long enough to show.
    expect(times.estimate('/w', 'sleep 2m && ls out')).toMatchObject({ ms: 2 * MIN, runs: 0 });
    expect(times.estimate('/w', 'sleep 20; ls out')).toBeUndefined();
  });

  it('neither keeps nor estimates a loop that waits for something else', () => {
    const loop = `until ls .beluga/scratch/done.png >/dev/null 2>&1 || ! pgrep -f "render" >/dev/null; do sleep 3; done; ls .beluga/scratch | grep done`;
    expect(commandShape(loop, '/w')?.waits).toBe(true);
    expect(commandShape('for i in 1 2 3; do curl -s localhost:3000 && break; sleep 5; done')?.waits).toBe(true);
    expect(commandShape('for f in *.ts; do npx tsc $f; done')?.waits).toBe(false);
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', loop, 4 * MIN);
    times.record('/w', 'ls .beluga/scratch', 4 * MIN);
    expect(times.estimate('/w', loop)).toBeUndefined();
  });

  it('forgets times kept before sleeps and wait loops were left out', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'ct-')), 'times.json');
    const samples = [{ at: 4 * MIN, ms: 4 * MIN }];
    writeFileSync(file, JSON.stringify({ version: 1, projects: { [path.resolve('/w')]: { usedAt: 4 * MIN, commands: { 'sleep #; ls <scratch>': { samples }, 'until ls x; do sleep #; done': { samples }, 'npm test': { samples } } } } }));
    const times = new CommandTimes({ file, now: () => 5 * MIN });
    expect(times.estimate('/w', 'sleep 5; ls .beluga/scratch/a')).toBeUndefined();
    expect(times.estimate('/w', 'npm test')?.ms).toBe(4 * MIN);
  });
});

describe('similar commands', () => {
  it('gives a never-seen command the time of a very similar one of the same program', () => {
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', 'pnpm -s exec tsc --noEmit -p packages/api/tsconfig.json', 2 * MIN);
    expect(times.estimate('/w', 'pnpm -s exec tsc --noEmit -p packages/api/tsconfig.json --pretty')?.ms).toBe(2 * MIN);
    expect(times.estimate('/w', 'npx tsc --noEmit -p packages/api/tsconfig.json --pretty')).toBeUndefined();
    times.record('/w', 'npx vitest run', 3 * MIN);
    expect(times.estimate('/w', 'npx vitest run tests/a.test.ts')).toBeUndefined();
  });
});
