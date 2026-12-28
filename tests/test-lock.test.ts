import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import setup, { type TestRun, trySlot } from '../scripts/test-lock.mjs';
import { worktreeOf } from '../scripts/e2e-lock.mjs';

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'klaud-tests-'));
const run = (over: Partial<TestRun> = {}): TestRun => ({ pid: process.pid, name: 'KLD-49', worktree: '/w/kld-49', startedAt: Date.now(), ...over });

/** A pid that's surely dead: a process that ran and exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((r) => child.on('exit', r));
  return child.pid!;
}

describe.skipIf(process.platform === 'win32')('the slots', () => {
  it('takes over a slot whose run died without giving it back', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'slot-0.json'), JSON.stringify(run({ pid: await deadPid(), name: 'KLD-9' })));
    const got = trySlot(run(), { dir, slots: 1 });
    expect(got.ok).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, 'slot-0.json'), 'utf8')).pid).toBe(process.pid);
  });
});

// Not on Windows: nice and ps.

describe.skipIf(process.platform === 'win32')("vitest's global setup", () => {
  const saved = { dir: process.env.KLAUD_TEST_DIR, slot: process.env.KLAUD_TEST_SLOT, slots: process.env.KLAUD_TEST_SLOTS };
  afterEach(() => {
    for (const [key, value] of [['KLAUD_TEST_DIR', saved.dir], ['KLAUD_TEST_SLOT', saved.slot], ['KLAUD_TEST_SLOTS', saved.slots]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('holds a slot for the run and gives it back at the end', async () => {
    const dir = tmp();
    process.env.KLAUD_TEST_DIR = dir;
    delete process.env.KLAUD_TEST_SLOT;
    delete process.env.KLAUD_TEST_SLOTS;
    const teardown = await setup();
    const slot = JSON.parse(readFileSync(path.join(dir, 'slot-0.json'), 'utf8'));
    expect(slot.pid).toBe(process.pid);
    // Named after whichever worktree runs the suite (its task key, or its folder).
    expect(slot.worktree).toBe(worktreeOf(process.cwd()));
    expect(slot.name).toMatch(/\S/);
    expect(process.env.KLAUD_TEST_SLOT).toBe(path.join(dir, 'slot-0.json'));
    teardown?.();
    expect(existsSync(path.join(dir, 'slot-0.json'))).toBe(false);
  });
});

// Not on Windows: nice and ps.
