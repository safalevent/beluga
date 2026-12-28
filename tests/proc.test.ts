import { afterAll, expect, it } from 'vitest';
import { type ExecFileException, execFileSync } from 'node:child_process';
import { crashProcThreads, execFile, spawn } from '../src/core/proc.js';
import { waitFor } from './helpers.js';

// On Windows these go through the worker thread; elsewhere the same rules hold for Node's own.
const node = process.execPath;
interface Ran { readonly err: ExecFileException | null; readonly out: string; readonly error: string }
const run = (script: string, options: Parameters<typeof execFile>[2] = {}, input?: string): Promise<Ran> =>
  new Promise((resolve) => {
    const child = execFile(node, ['-e', script], { windowsHide: true, ...options }, (err, out, error) => resolve({ err, out: String(out), error: String(error) }));
    child.stdin?.end(input);
  });

afterAll(crashProcThreads);

it('gives an execFile’s output as it comes to who listens, and all of it at the end', async () => {
  let heard = '';
  const out = await new Promise((resolve) => {
    // It ends only once its first words were heard.
    const child = execFile(node, ['-e', "process.stdout.write('one'); process.stdin.on('data', () => process.stdout.write('two', () => process.exit()))"], { windowsHide: true }, (_err, all) => resolve(all));
    child.stdout!.on('data', (d) => {
      expect(typeof d).toBe('string');
      heard += d;
      if (heard === 'one') child.stdin!.write('go');
    });
  });
  expect(out).toBe('onetwo');
  expect(heard).toBe('onetwo');
});

it('answers a call that waits on the thread, though long-lived programs start at the same moment', async () => {
  // Such a program got the output pipe of the one waited for: the engine stood still for as long as it ran.
  const lasting: ReturnType<typeof spawn>[] = [];
  const start = () => lasting.push(spawn(node, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true }));
  // Their threads are up from here on, so each start below falls together with a call.
  for (let i = 0; i < 4; i++) start();
  await Promise.all(lasting.map((child) => new Promise((resolve) => child.once('spawn', resolve))));
  const left = lasting.splice(0);
  try {
    for (let i = 0; i < 16; i++) {
      start();
      expect(execFileSync('git', ['--version'], { encoding: 'utf8', timeout: 5_000, windowsHide: true })).toContain('git');
    }
  } finally {
    // Ended before the next test, which crashes their thread: one still closing would be an error nobody hears.
    await Promise.all([
      ...left.map((child) => new Promise((resolve) => (child.once('close', resolve), child.kill()))),
      ...lasting.map((child) => new Promise((resolve) => child.once('close', resolve).once('spawn', () => child.kill()))),
    ]);
  }
}, 30_000);

it.runIf(process.platform === 'win32')('one program’s bad ask is its own error: the others on its thread go on', async () => {
  const started = Array.from({ length: 5 }, () => spawn(node, ['-e', "process.stdin.on('data', (d) => process.stdout.write(d)).on('end', () => process.exit(7))"], { windowsHide: true }));
  await Promise.all(started.map((child) => new Promise((resolve) => child.once('spawn', resolve))));
  const codes = started.map((child) => new Promise((resolve) => child.once('exit', resolve)));
  const [bad] = started;
  const failed = new Promise((resolve) => bad!.once('error', resolve));
  bad!.kill('SIGNOPE' as NodeJS.Signals);
  expect(await failed).toMatchObject({ code: 'ERR_UNKNOWN_SIGNAL' });
  for (const child of started) child.stdin.end('x');
  expect(await Promise.all(codes)).toEqual([7, 7, 7, 7, 7]);
});

it('says a write its program never took failed, and only to who asked', async () => {
  const child = spawn(node, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true });
  child.stdin.on('error', () => undefined);
  await new Promise((resolve) => child.once('spawn', resolve));
  const wrote = new Promise((resolve) => child.stdin.write(Buffer.alloc(8 * 1024 * 1024), resolve));
  child.kill();
  expect(await wrote).toBeInstanceOf(Error);
});

it.runIf(process.platform === 'win32')('fails what ran when its thread crashes, ends it, and starts the next in a new one', async () => {
  const child = spawn(node, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true });
  const failed = new Promise((resolve) => child.on('error', resolve));
  await new Promise((resolve) => child.once('spawn', resolve));
  const command = run('setInterval(() => {}, 1000)');
  await crashProcThreads();
  expect(await failed).toBeInstanceOf(Error);
  expect((await command).err?.message).toContain('stopped');
  await waitFor(() => {
    try {
      process.kill(child.pid!, 0);
      return false;
    } catch {
      return true;
    }
  });
  expect((await run('console.log(1)')).out.trim()).toBe('1');
});
