import { afterEach, expect, it, vi } from 'vitest';

// Every command hangs: never calls back, and stays open even after it's killed (a stuck ps -E or lsof on macOS).
const { child, execFile } = vi.hoisted(() => {
  const child = { kill: vi.fn(), unref: vi.fn(), on: vi.fn(), stdout: { destroy: vi.fn() }, stderr: { destroy: vi.fn() } };
  return { child, execFile: vi.fn((..._args: unknown[]) => child) };
});
// What the engine starts on Windows goes through another thread, where this mock isn't.
vi.mock('../src/core/proc.js', () => import('node:child_process'));
vi.mock('node:child_process', () => ({ execFile }));
// Linux finds ports in /proc with real file reads, which fake time can't hurry: on a busy CI runner the walk
// over every process's fds outlasted the 30 s of fake time. Here /proc answers nothing, at once.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const none = (): Promise<never> => Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
  return { ...real, default: { ...real, readFile: none, readdir: none, readlink: none }, readFile: none, readdir: none, readlink: none };
});
import { runBounded } from '../src/workspaces/bounded-run.js';
import { closeLeftovers, openIn } from '../src/workspaces/leftovers.js';

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('a command that never closes answers by its deadline, killed and let go', async () => {
  vi.useFakeTimers();
  const r = runBounded('lsof', ['-nP'], 1_000);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await r).toEqual({ ok: false, out: '', late: true });
  expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  expect(child.stdout.destroy).toHaveBeenCalledOnce();
  expect(child.unref).toHaveBeenCalledOnce();
});

it.skipIf(process.platform === 'win32')('looking for what a worktree runs finishes when ps, lsof and Docker all hang', async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let done = false;
  const look = openIn('/a/worktree').then((r) => ((done = true), r));
  // Every step's own deadline, one after another: never "for good".
  await vi.advanceTimersByTimeAsync(30_000);
  expect(done).toBe(true);
  expect(await look).toEqual({ servers: [], processes: [], containers: [], volumes: [], terminals: [] });
  const closing = closeLeftovers('/a/worktree');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await closing).toEqual({ processes: 0 });
  warn.mockRestore();
});

