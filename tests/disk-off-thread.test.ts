import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PolicyContext, decideTool, lookAtCall } from '../src/agent/policy.js';
import { isDotenvPath, isNeverSent, isOnlyBelugaPrivate, isSecretPath, lookAhead, namesSecret, neverWaitForDisk } from '../src/core/shares.js';
import { LocalFiles } from '../src/core/local-files.js';
import { fetchSource } from '../src/core/views/sources.js';
import { onBlockingCall } from '../src/daemon/stall.js';

/** In the engine, whether a path is a secret never waits for the disk on its thread: a busy one held it for 21 s. */
describe('a check for a secret in the engine', () => {
  let dir: string;
  let home: string;
  let project: string;
  let undo: () => void;
  let stop: () => void;
  let asks: string[];
  const saved = process.env.BELUGA_HOME;

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'beluga-disk-')));
    home = path.join(dir, 'home');
    project = path.join(dir, 'project');
    mkdirSync(path.join(project, 'src'), { recursive: true });
    mkdirSync(home);
    writeFileSync(path.join(home, 'settings.json'), '{}');
    writeFileSync(path.join(project, 'src', 'a.ts'), 'a');
    // A folder link: Windows makes one (a junction) without asking for more rights.
    symlinkSync(home, path.join(project, 'innocent'), 'junction');
    process.env.BELUGA_HOME = home;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    undo = neverWaitForDisk();
    asks = [];
    stop = onBlockingCall((call) => void asks.push(call.name));
  });
  afterEach(() => {
    stop();
    undo();
    vi.restoreAllMocks();
    if (saved === undefined) delete process.env.BELUGA_HOME;
    else process.env.BELUGA_HOME = saved;
    rmSync(dir, { recursive: true, force: true });
  });

  it('counts a path nobody asked about as one, without asking the disk', () => {
    const file = path.join(project, 'src', 'a.ts');
    expect(isSecretPath(file)).toBe(true);
    expect(isNeverSent(file)).toBe(true);
    // What would let it through is never said of it.
    expect(isOnlyBelugaPrivate(file)).toBe(false);
    expect(isDotenvPath(path.join(project, '.env'))).toBe(false);
    expect(asks).toEqual([]);
  });

  it('knows it once it was asked off the thread, a link into Beluga’s home and a new file too', async () => {
    const linked = path.join(project, 'innocent', 'settings.json');
    const made = path.join(project, 'src', 'not', 'yet.ts');
    await lookAhead(project, ['src/a.ts', linked, made]);
    expect(isSecretPath(path.join(project, 'src', 'a.ts'))).toBe(false);
    expect(isSecretPath(made)).toBe(false);
    expect(isSecretPath(linked)).toBe(true);
    expect(isNeverSent(linked)).toBe(true);
    // Only words: judged by the name.
    expect(namesSecret(linked)).toBe(false);
    expect(namesSecret(path.join(home, 'settings.json'))).toBe(true);
    expect(asks).toEqual([]);
  });

  it('judges a tool call, a folder search too, without a file call on the thread', async () => {
    const ctx: PolicyContext = { cwd: project, roots: [project], autoEdit: false };
    const judge = async (tool: string, input: Record<string, unknown>) => {
      await lookAtCall(tool, input, ctx);
      asks = [];
      const said = decideTool(tool, input, ctx);
      return { said, asks: [...asks] };
    };
    expect(await judge('Read', { file_path: 'src/a.ts' })).toEqual({ said: 'allow', asks: [] });
    expect(await judge('Read', { file_path: 'innocent/settings.json' })).toEqual({ said: 'deny', asks: [] });
    expect(await judge('Grep', { pattern: 'a', path: path.join(project, 'src') })).toEqual({ said: 'allow', asks: [] });
    // The link in the folder leads to Beluga's files.
    expect(await judge('Grep', { pattern: 'a', path: project })).toEqual({ said: 'deny', asks: [] });
  });

  /** Each wait for the disk takes longer than an answer counts. */
  async function onSlowDisk<T>(run: () => Promise<T>): Promise<T> {
    let now = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    let on = true;
    const tick = (): void => {
      now += 6_000;
      if (on) setImmediate(tick);
    };
    setImmediate(tick);
    try {
      return await run();
    } finally {
      on = false;
    }
  }

  it('refuses no normal file when the disk is slow: a list, a view of a folder, a search', async () => {
    for (let i = 0; i < 20; i++) writeFileSync(path.join(project, 'src', `${i}.txt`), 'x');
    writeFileSync(path.join(project, 'src', 'id_rsa'), 'x');
    const src = path.join(project, 'src');
    expect((await onSlowDisk(() => new LocalFiles().list(src))).entries).toHaveLength(21);
    const view = await onSlowDisk(() => fetchSource({ kind: 'folder', path: src }, { offset: 0, limit: 100 }));
    expect(view).toMatchObject({ total: 21 });
    const ctx: PolicyContext = { cwd: project, roots: [project], autoEdit: false };
    const search = { pattern: 'a', path: src, glob: '*.ts' };
    expect(await onSlowDisk(async () => {
      await lookAtCall('Grep', search, ctx);
      return decideTool('Grep', search, ctx);
    })).toBe('allow');
    expect(console.warn).not.toHaveBeenCalled();
  });
});
