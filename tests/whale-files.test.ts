import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type PolicyContext, decideTool } from '../src/agent/policy.js';
import { belugaHome } from '../src/core/home.js';
import { WhaleFiles } from '../src/core/sentinel/whale-files.js';
import { setup, until } from './sentinel-fakes.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-whale-files-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('a whale’s own folder', () => {
  it('no name leads out of it, nor to a secret or a hidden file', () => {
    const files = new WhaleFiles(dir);
    const root = files.make('sn_a')!;
    writeFileSync(path.join(dir, 'sentinel.json'), '{}');
    for (const name of ['../../../sentinel.json', '/etc/hosts', '.hidden', 'a/../../sn_b/x.txt', '.env', 'keys/id_rsa', '']) {
      expect(files.read('sn_a', name), name).toBeUndefined();
      expect(files.write('sn_a', name, bytes('x')), name).toBe(false);
    }
    expect(files.write('sn_a', 'charts/july.csv', bytes('a,b'))).toBe(true);
    writeFileSync(path.join(root, '.env'), 'KEY=1');
    expect(files.list('sn_a').map((f) => f.name)).toEqual(['charts/july.csv']);
  });

  // Symlinks need privileges on Windows.
  it.skipIf(process.platform === 'win32')('a link out of it is not listed, read or written through', () => {
    const files = new WhaleFiles(dir);
    const root = files.make('sn_a')!;
    const outside = path.join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'mine.txt'), 'mine');
    symlinkSync(outside, path.join(root, 'way'));
    symlinkSync(path.join(outside, 'mine.txt'), path.join(root, 'link.txt'));
    expect(files.list('sn_a')).toEqual([]);
    for (const name of ['way/mine.txt', 'link.txt']) {
      expect(files.read('sn_a', name)).toBeUndefined();
      expect(files.write('sn_a', name, bytes('theirs'))).toBe(false);
    }
    expect(readFileSync(path.join(outside, 'mine.txt'), 'utf8')).toBe('mine');
  });

  it('is there for each run, a run keeps what it made for you, and deleting the whale hands the files over', async () => {
    const home = path.join(dir, 'home');
    let n = 0;
    const s = setup({
      dir,
      home,
      shell: async (_command, _cwd, _ms, env) => {
        const root = env.WHALE_FILES!;
        writeFileSync(path.join(root, 'work', 'notes.md'), `run ${++n}`);
        if (n === 1) writeFileSync(path.join(root, 'Report.md'), 'Hello');
        return { exitCode: 0, output: 'ok', truncated: false, timedOut: false, ms: 1 };
      },
    });
    const made = s.sentinels.create({ name: 'Pages', steps: [{ kind: 'script', name: 'Make', command: 'make', cwd: 'home', timeoutSec: 5 }] });
    const run = async (): Promise<unknown> => {
      const { id } = s.sentinels.start(made.id, 'you');
      await until(() => s.sentinels.runGet(id).run.state === 'done');
      return s.sentinels.runGet(id).run.made;
    };
    expect(await run()).toEqual([{ name: 'Report.md', size: 5 }]);
    expect(await run()).toBeUndefined();
    s.sentinels.remove(made.id);
    expect(readFileSync(path.join(home, 'Downloads', 'Beluga', 'Pages', 'Files', 'Report.md'), 'utf8')).toBe('Hello');
  });
});

describe('what an agent may do in its whale’s folder', () => {
  const root = path.join(belugaHome(), 'sentinel', 'files');
  const mine = path.join(root, 'sn_mine');
  const own: PolicyContext = { cwd: '/work/proj', roots: ['/work/proj'], autoEdit: false, askOnly: true, scope: 'full', dotenv: true, yourRun: true, whaleFolder: mine };
  const write = (at: string, ctx = own) => decideTool('Write', { file_path: at, content: 'x' }, ctx);
  beforeEach(() => mkdirSync(path.join(mine, 'work'), { recursive: true }));

  it('it reads and writes there, but saves no program from a run that may change nothing else', () => {
    expect(write(path.join(mine, 'report.md'))).toBe('allow');
    expect(decideTool('Read', { file_path: path.join(mine, 'work', 'x.py') }, own)).toBe('allow');
    expect(decideTool('Grep', { pattern: 'x', path: mine }, own)).toBe('allow');
    expect(write(path.join(mine, 'work', 'x.py'))).toBe('deny');
    expect(write(path.join(mine, 'work', 'x.py'), { ...own, askOnly: false })).toBe('allow');
  });

  it('nothing beside it, no secret in it, and nobody else', () => {
    expect(write(path.join(root, 'sn_other', 'report.md'))).toBe('deny');
    expect(write(`${mine}/../../../daemon.json`)).toBe('deny');
    expect(write(path.join(mine, '.env'), { ...own, dotenv: false })).toBe('deny');
    expect(decideTool('Glob', { pattern: '../../**', path: mine }, own)).toBe('deny');
    expect(write(path.join(mine, 'report.md'), { ...own, yourRun: false, dotenv: false })).toBe('deny');
    expect(decideTool('Read', { file_path: path.join(mine, 'report.md') }, { ...own, whaleFolder: undefined })).toBe('deny');
  });
});
