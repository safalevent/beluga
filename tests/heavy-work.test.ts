import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HEAVY_WORK_DEFAULT, heavyBudget } from '../src/shared/heavy-work.js';
import { GATE_SCRIPT, GAVE_UP, type Gate, gatedBashInput, isHeavyCommand, maxWaitSec, runningHeavy } from '../src/workspaces/heavy-work.js';

describe('which commands are heavy work', () => {
  it.each([
    'npm test',
    'CI=1 npx tsc --noEmit',
    'cd web && npm run lint 2>&1 | tail -20',
    'cargo test --workspace',
  ])('%s is heavy', (command) => expect(isHeavyCommand(command)).toBe(true));

  it.each([
    'npm run dev',
    'tsc --watch',
    'npm test &',
    '',
  ])('%s is not', (command) => expect(isHeavyCommand(command)).toBe(false));
});

describe('what heavy work gets', () => {
  const mac = { memGB: 24, cores: 14 };

  it('Auto sizes runs and workers from memory and cores', () => {
    expect(heavyBudget(HEAVY_WORK_DEFAULT, mac)).toEqual({ runs: 3, workers: 4, lowMemory: 20 });
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 8, cores: 8 })).toEqual({ runs: 1, workers: 2, lowMemory: 20 });
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 128, cores: 32 })).toEqual({ runs: 8, workers: 4, lowMemory: 20 });
    // Always at least one run with one worker, however small.
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 2, cores: 1 })).toEqual({ runs: 1, workers: 1, lowMemory: 20 });
  });
});

describe('a heavy Bash call, wrapped', () => {
  const gate: Gate = { node: '/n/node', script: '/h/gate.mjs', slots: '/h/slots', budget: { runs: 2, workers: 3, lowMemory: 20 } };

  it('takes a turn, runs the command and gives the turn back', () => {
    const out = gatedBashInput('Bash', { command: 'npm test', description: 'Run tests' }, gate, 'abc', 'w: npm test');
    expect(out?.description).toBe('Run tests');
    const command = String(out?.command);
    expect(command).toContain(`'/n/node' '/h/gate.mjs' take '/h/slots' 'abc' $$ 2 3 20 60 'w: npm test'`);
    expect(command).toContain('{\nnpm test\n}');
    expect(command).toContain(`'/n/node' '/h/gate.mjs' give '/h/slots' 'abc'`);
    expect(command).toContain(`(exit ${GAVE_UP})`);
  });

  it('waits its turn without a limit in the background, and within its timeout in front', () => {
    expect(String(gatedBashInput('Bash', { command: 'npm test', run_in_background: true }, gate, 'a', 'l')?.command)).toContain(' 2 3 20 0 ');
    expect(maxWaitSec(undefined)).toBe(60);
    expect(maxWaitSec(600_000)).toBe(240);
    expect(maxWaitSec(10_000)).toBe(15);
  });

  it('leaves light commands, other tools and gated ones alone', () => {
    expect(gatedBashInput('Bash', { command: 'git status' }, gate, 'a', 'l')).toBeUndefined();
    expect(gatedBashInput('Read', { command: 'npm test' }, gate, 'a', 'l')).toBeUndefined();
    const once = gatedBashInput('Bash', { command: 'npm test' }, gate, 'a', 'l')!;
    expect(gatedBashInput('Bash', once, gate, 'b', 'l')).toBeUndefined();
  });
});

// Real shells and a real gate script: not on Windows (Claude Code's Bash there is Git Bash; the gate is POSIX-only for now).
describe.skipIf(process.platform === 'win32')('the gate script', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const setup = () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'heavy-'));
    dirs.push(home);
    const script = path.join(home, 'gate.mjs');
    writeFileSync(script, GATE_SCRIPT);
    const slots = path.join(home, 'slots');
    const gate = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 20_000 });
    return { home, script, slots, gate };
  };
  // lowMemory 0: the test never depends on how much memory this machine has free.
  const take = (g: ReturnType<typeof setup>, id: string, pid: number, wait = 0, runs = 1) => g.gate('take', g.slots, id, String(pid), String(runs), '3', '0', String(wait), `label ${id}`);

  it('frees a turn whose shell is gone', () => {
    const g = setup();
    const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
    expect(take(g, 'gone', dead).status).toBe(0);
    expect(runningHeavy(g.slots)).toEqual([]);
    expect(take(g, 'next', process.pid, 1).status).toBe(0);
  });

  it('runs the wrapped command with its workers, keeps its exit status and gives the turn back', () => {
    const g = setup();
    const gate: Gate = { node: process.execPath, script: g.script, slots: g.slots, budget: { runs: 1, workers: 5, lowMemory: 0 } };
    const wrapped = String(gatedBashInput('Bash', { command: 'npm test' }, gate, 'run', 'w: npm test')?.command).replace('{\nnpm test\n}', `{\necho "workers=$VITEST_MAX_WORKERS"; sh -c 'echo "inherited=$TEST_CONCURRENCY"'; (exit 3)\n}`);
    // The gate keeps a count already set, so a suite run under a gate (Beluga's own) must not pass its counts on.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'VITEST_MAX_WORKERS' && k !== 'TEST_CONCURRENCY'));
    for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh'].filter((sh) => existsSync(sh))) {
      const run = spawnSync(shell, ['-c', wrapped], { encoding: 'utf8', timeout: 20_000, env });
      expect(run.stdout.trim(), shell).toBe('workers=5\ninherited=5');
      expect(run.status, shell).toBe(3);
      expect(readdirSync(g.slots), shell).toEqual([]);
    }
  });
});
