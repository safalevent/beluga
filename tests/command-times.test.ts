import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandTimes, commandKey } from '../src/core/command-times.js';
import { commandEta } from '../src/shared/command-eta.js';

const MIN = 60_000;

describe('commandKey', () => {
  it('treats small changes in how a command is run as the same command', () => {
    const base = commandKey('npm test', '/w/a');
    expect(commandKey('cd /w/b && npm test 2>&1 | tail -20', '/w/b')).toBe(base);
    expect(commandKey('CI=1 npm test > /tmp/out.log', '/w/a')).toBe(base);
    const wait = (n: number): string | undefined => commandKey(`until grep -q "^exit " /tmp/onb-full-tests${n}.log; do sleep 5; done; tail -1 /tmp/onb-full-tests${n}.log; grep -E "^ℹ (tests|pass|fail)" /tmp/x.log | tail -3`, '/w');
    expect(wait(3)).toBe(wait(4));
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

  it('forgets times kept before sleeps and wait loops were left out', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'ct-')), 'times.json');
    const samples = [{ at: 4 * MIN, ms: 4 * MIN }];
    writeFileSync(file, JSON.stringify({ version: 1, projects: { [path.resolve('/w')]: { usedAt: 4 * MIN, commands: { 'sleep #; ls <scratch>': { samples }, 'until ls x; do sleep #; done': { samples }, 'npm test': { samples } } } } }));
    const times = new CommandTimes({ file, now: () => 5 * MIN });
    expect(times.estimate('/w', 'sleep 5; ls .beluga/scratch/a')).toBeUndefined();
    expect(times.estimate('/w', 'npm test')?.ms).toBe(4 * MIN);
  });
});
