import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decideTool } from '../src/agent/policy.js';
import { belugaHome } from '../src/core/home.js';
import { runSentinelShell } from '../src/core/sentinel/runner.js';
import { headOf, tailOf } from '../src/core/text-cut.js';
import { setup, until } from './sentinel-fakes.js';

/** A whale run's agent reads its own run's step outputs, which its prompt names, and nothing else there. */
describe('reading a whale run’s step outputs', () => {
  const runs = path.join(belugaHome(), 'sentinel', 'runs');
  const mine = path.join(runs, 'run_mine');
  const file = (run: string, name: string): string => {
    mkdirSync(path.join(runs, run), { recursive: true });
    const at = path.join(runs, run, name);
    writeFileSync(at, '{}');
    return at;
  };
  // A main folder with Look access, as the run that was refused.
  const own = { cwd: '/work/proj', roots: ['/work/proj'], autoEdit: false, askOnly: true, scope: 'full' as const, dotenv: true, yourRun: true, stepFolder: mine };
  const read = (at: string, ctx: Parameters<typeof decideTool>[2] = own) => decideTool('Read', { file_path: at }, ctx);

  it('its own run’s step files are read, and searched one at a time', () => {
    for (const name of ['step-1.txt', 'step-12.json']) expect(read(file('run_mine', name))).toBe('allow');
    expect(decideTool('Grep', { pattern: 'title', path: path.join(mine, 'step-1.txt') }, own)).toBe('allow');
    expect(decideTool('Bash', { command: `jq .total ${path.join(mine, 'step-1.txt')}` }, own)).not.toBe('deny');
  });

  it('another run, the rest of the folder, Beluga’s own files and a way out stay refused', () => {
    file('run_mine', 'step-1.txt');
    writeFileSync(path.join(belugaHome(), 'daemon.json'), '{}');
    expect(read(file('run_other', 'step-1.txt'))).toBe('deny');
    expect(read(file('run_mine', 'trigger.json'))).toBe('deny');
    expect(read(path.join(belugaHome(), 'daemon.json'))).toBe('deny');
    expect(read(`${mine}/../run_other/step-1.txt`)).toBe('deny');
    expect(read(`${mine}/../../../daemon.json`)).toBe('deny');
    expect(decideTool('Grep', { pattern: 'x', path: mine }, own)).toBe('deny');
    expect(decideTool('Write', { file_path: path.join(mine, 'step-1.txt'), content: 'x' }, { ...own, askOnly: false })).toBe('deny');
  });

  // Symlinks need privileges on Windows.
  it.skipIf(process.platform === 'win32')('a link named like a step file is judged where it leads', () => {
    file('run_mine', 'step-1.txt');
    writeFileSync(path.join(belugaHome(), 'daemon.json'), '{}');
    const link = path.join(mine, 'step-9.txt');
    rmSync(link, { force: true });
    symlinkSync(path.join(belugaHome(), 'daemon.json'), link);
    expect(read(link)).toBe('deny');
  });

  it('someone else’s request, and a chat that is no whale run, stay refused', () => {
    const at = file('run_mine', 'step-1.txt');
    expect(read(at, { ...own, yourRun: false, dotenv: false })).toBe('deny');
    expect(read(at, { ...own, stepFolder: undefined })).toBe('deny');
  });
});

describe('which run’s folder a conversation gets', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('its own, while it runs and when you reply later; no other chat or person', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-step-read-'));
    dirs.push(dir);
    const during: Array<string | undefined> = [];
    const s = setup({
      dir,
      reply: (a) => {
        during.push(s.sentinels.forRun(a.channel, 'p-me')?.stepFolder);
        return 'done';
      },
    });
    const made = s.sentinels.create({
      name: 'Pages',
      projectId: 'api',
      steps: [
        { kind: 'script', name: 'Fetch', command: 'fetch', cwd: 'home', timeoutSec: 5 },
        { kind: 'claude', where: 'project', prompt: '{{previous}}' },
      ],
    });
    const run = s.sentinels.start(made.id, 'you');
    await until(() => !['queued', 'running'].includes(s.sentinels.runGet(run.id).run.state));
    const folder = path.join(dir, 'sentinel', 'runs', run.id);
    const { channel } = s.asked[0]!;
    expect(during).toEqual([folder]);
    expect(s.sentinels.forRun(channel, 'p-me')?.stepFolder).toBe(folder);
    expect(s.sentinels.forRun('ws:elsewhere', 'p-me')?.stepFolder).toBeUndefined();
    expect(s.sentinels.forRun(channel, 'p-friend')).toBeUndefined();
  });
});

describe('a step’s output cut or read in parts keeps its characters whole', () => {
  it('no half emoji at either cut', () => {
    expect(headOf('ab🎄cd', 3)).toBe('ab');
    expect(headOf('ab🎄cd', 4)).toBe('ab🎄');
    expect(tailOf('ab🎄cd', 3)).toBe('cd');
    expect(tailOf('ab🎄cd', 4)).toBe('🎄cd');
  });

  it.skipIf(process.platform === 'win32')('an emoji that arrives in two chunks', async () => {
    const res = await runSentinelShell("printf '\\360\\237'; sleep 0.3; printf '\\216\\204'", os.tmpdir(), 5000, {}, new AbortController().signal);
    expect(res.output).toBe('🎄');
  });
});
