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

  it('counts an inline script by its text, and finds the slow part among quick steps', () => {
    const edit = (words: string): string => `python3 - <<'EOF'\nopen('a.md','w').write("${words}")\nEOF\ncd .. && git diff --stat | tail -3; lsof -ti :3210 | xargs kill 2>/dev/null; sleep 2; VERIFY_OUT=$PWD/.beluga/scratch/v .claude/skills/verify/verify.sh 2>&1 | tail -3`;
    expect(commandKey(edit('one'), '/w')).toBe(commandKey(edit('one'), '/w'));
    expect(commandKey(edit('one'), '/w')).not.toBe(commandKey(edit('two'), '/w'));
    expect(commandKey(edit('one'), '/w')).not.toContain('write');
    expect(commandShape(edit('one'), '/w')?.slowPart).toBe('.claude/skills/verify/verify.sh');
    expect(commandShape('npm run build && npm test')?.slowPart).toBeUndefined();
    expect(commandKey(`python3 -c "${'x'.repeat(200)}"`)).not.toBe(commandKey(`python3 -c "${'y'.repeat(200)}"`));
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

  it('shares one history between a slow command alone and behind quick steps', () => {
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', `python3 - <<'EOF'\nprint(1)\nEOF\ngit diff --stat; sleep 2; ./verify.sh 2>&1 | tail -3`, 2 * MIN);
    expect(times.estimate('/w', './verify.sh')?.ms).toBe(2 * MIN);
    times.record('/w', './verify.sh', 3 * MIN);
    expect(times.estimate('/w', `python3 - <<'EOF'\nprint(2)\nEOF\nrm -rf out; ./verify.sh`)?.runs).toBe(2);
  });
});

describe('commandEta', () => {
  it('fills up to the usual time and then says it is over', () => {
    const est = { ms: 2 * MIN, runs: 3, lowMs: 2 * MIN, highMs: 2 * MIN };
    expect(commandEta(est, MIN).fraction).toBeCloseTo(0.5);
    const late = commandEta(est, 3 * MIN);
    expect(late.over).toBe(true);
    expect(late.fraction).toBe(1);
  });
});
