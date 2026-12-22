import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import setup, { type TestRun, releaseSlot, trySlot, waitForSlot, waitingLine } from '../scripts/test-lock.mjs';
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
  it('lets N runs in and tells the next one who it waits for', () => {
    const dir = tmp();
    const parent = process.ppid;
    expect(trySlot(run({ name: 'KLD-1' }), { dir, slots: 2 }).ok).toBe(true);
    // Another live process (the one that started vitest) holds the second.
    expect(trySlot(run({ pid: parent, name: 'KLD-2' }), { dir, slots: 2 }).ok).toBe(true);
    const third = trySlot(run({ pid: 999_999_999, name: 'KLD-3' }), { dir, slots: 2 });
    expect(third.ok).toBe(false);
    if (third.ok) return;
    expect(third.holders.map((h) => h.name)).toEqual(['KLD-1', 'KLD-2']);
    expect(waitingLine(third.holders, 2)).toBe('waiting for a unit-test slot: KLD-1, KLD-2 are running (2 at a time; KLAUD_TEST_SLOTS changes it)');
  });

  it('gives a run its own slot again, and frees it only for its owner', () => {
    const dir = tmp();
    const got = trySlot(run(), { dir, slots: 1 });
    expect(got).toEqual({ ok: true, file: path.join(dir, 'slot-0.json') });
    expect(trySlot(run(), { dir, slots: 1 }).ok).toBe(true);
    if (!got.ok) return;
    releaseSlot(got.file, process.pid + 1);
    expect(existsSync(got.file)).toBe(true);
    releaseSlot(got.file);
    expect(existsSync(got.file)).toBe(false);
  });

  it('takes over a slot whose run died without giving it back', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'slot-0.json'), JSON.stringify(run({ pid: await deadPid(), name: 'KLD-9' })));
    const got = trySlot(run(), { dir, slots: 1 });
    expect(got.ok).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, 'slot-0.json'), 'utf8')).pid).toBe(process.pid);
  });

  it('waits for a slot to free up, saying who it waits for once', async () => {
    const dir = tmp();
    const other = trySlot(run({ pid: process.ppid, name: 'KLD-2' }), { dir, slots: 1 });
    expect(other.ok).toBe(true);
    const said: string[] = [];
    const waiting = waitForSlot(run(), { dir, slots: 1, pollMs: 20, log: (l) => said.push(l) });
    await new Promise((r) => setTimeout(r, 120));
    if (other.ok) releaseSlot(other.file, process.ppid);
    expect(await waiting).toBe(path.join(dir, 'slot-0.json'));
    expect(said).toEqual(['waiting for a unit-test slot: KLD-2 is running (1 at a time; KLAUD_TEST_SLOTS changes it)']);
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
