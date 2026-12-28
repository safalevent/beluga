import { describe, expect, it } from 'vitest';
import { trackedSpawn } from '../src/agent/runtime/claude/claude-process.js';
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const until = async (test: () => boolean, ms = 15_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return test();
};

/** B22-83: a stopped run's shells (a `sleep` the turn started) end with it, so they hold no task folder. */
describe.skipIf(process.platform !== 'win32')('stopping Claude Code on Windows', () => {
  it('ends what it started too, though the SDK closes its input and kills it at once', async () => {
    const abort = new AbortController();
    // Stands in for Claude Code: it starts a long-lived child (the turn's shell) and prints its pid, and ends once its input does.
    const script = "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' }); console.log(c.pid); process.stdin.on('end', () => process.exit()).resume();";
    const child = trackedSpawn(() => undefined).spawn({ command: process.execPath, args: ['-e', script], env: process.env, signal: abort.signal } as unknown as SpawnOptions) as unknown as import('node:child_process').ChildProcess;
    const shell = await new Promise<number>((resolve) => child.stdout!.once('data', (d: Buffer) => resolve(Number(String(d).trim()))));
    expect(alive(shell)).toBe(true);
    abort.abort();
    child.stdin!.end();
    child.kill('SIGTERM');
    expect(await until(() => !alive(shell))).toBe(true);
  });
});
