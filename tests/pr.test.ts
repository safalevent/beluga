import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checksState, customPrPrompt, ensurePrPromptFile, parsePr, prPromptFile } from '../src/workspaces/pr.js';

type ExecCb = (err: Error | null, stdout: string, stderr: string) => void;
const exec = vi.hoisted(() => ({ impl: undefined as undefined | ((cmd: string, args: string[]) => { err?: Error; stdout?: string; stderr?: string }), calls: [] as Array<{ cmd: string; args: string[]; cwd?: string }> }));

// What the engine starts on Windows goes through another thread, where this mock isn't.
vi.mock('../src/core/proc.js', () => import('node:child_process'));
vi.mock('node:child_process', async (orig) => ({
  ...(await orig<typeof import('node:child_process')>()),
  execFile: (cmd: string, args: string[], opts: { cwd?: string }, cb: ExecCb) => {
    exec.calls.push({ cmd, args, cwd: opts.cwd });
    const r = exec.impl?.(cmd, args) ?? { err: new Error('not mocked') };
    queueMicrotask(() => cb(r.err ?? null, r.stdout ?? '', r.stderr ?? ''));
  },
}));

describe('checksState', () => {
  it('is passing when everything succeeded or was skipped', () => {
    expect(checksState([{ conclusion: 'SUCCESS' }, { state: 'success' }, { conclusion: 'SKIPPED' }, { conclusion: 'NEUTRAL' }])).toBe('passing');
  });

  it.each(['FAILURE', 'CANCELLED', 'ACTION_REQUIRED'])('%s is failing', (s) => {
    expect(checksState([{ conclusion: 'SUCCESS' }, { conclusion: s }])).toBe('failing');
  });

  it('failing wins over pending', () => {
    expect(checksState([{ status: 'IN_PROGRESS' }, { state: 'failure' }])).toBe('failing');
  });

  it.each(['IN_PROGRESS', 'QUEUED', 'EXPECTED'])('%s is pending', (s) => {
    expect(checksState([{ conclusion: 'SUCCESS' }, { status: s }])).toBe('pending');
  });
});

describe('parsePr', () => {
  it('returns undefined for bad JSON or missing fields', () => {
    expect(parsePr('not json')).toBeUndefined();
    expect(parsePr('null')).toBeUndefined();
    expect(parsePr(JSON.stringify({ url: 'u' }))).toBeUndefined();
    expect(parsePr(JSON.stringify({ number: '1', url: 'u' }))).toBeUndefined();
    expect(parsePr(JSON.stringify({ number: 1 }))).toBeUndefined();
  });
});

describe('custom PR prompt file', () => {
  let prev: string | undefined;
  let home: string;

  beforeEach(() => {
    prev = process.env.BELUGA_HOME;
    home = mkdtempSync(path.join(os.tmpdir(), 'klaud-pr-home-'));
    process.env.BELUGA_HOME = home;
  });

  afterEach(() => {
    if (prev === undefined) delete process.env.BELUGA_HOME;
    else process.env.BELUGA_HOME = prev;
  });

  it('ensurePrPromptFile does not overwrite an edited file', () => {
    mkdirSync(path.dirname(prPromptFile()), { recursive: true });
    writeFileSync(prPromptFile(), 'Mine {{branch}}\n');
    ensurePrPromptFile();
    expect(readFileSync(prPromptFile(), 'utf8')).toBe('Mine {{branch}}\n');
    expect(customPrPrompt()).toBe('Mine {{branch}}');
  });
});

describe('hasGh / findPr (gh mocked)', () => {
  const load = async () => {
    vi.resetModules();
    return import('../src/workspaces/pr.js');
  };
  // A checkout whose origin is on GitHub: gh is only asked about those.
  let repo: string;

  beforeEach(() => {
    exec.calls.length = 0;
    exec.impl = undefined;
    repo = mkdtempSync(path.join(os.tmpdir(), 'pr-find-'));
    mkdirSync(path.join(repo, '.git'));
    writeFileSync(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/kay/app.git\n');
  });

  it('asks gh for its saved login, never github.com: offline still reads as signed in (BLG-1199)', async () => {
    // `gh auth status` calls github.com and fails offline; `gh auth token` only reads this Mac's login.
    exec.impl = (_cmd, args) => (args.join(' ') === 'auth token' ? { stdout: 'gho_x\n' } : { err: new Error('dial tcp: lookup api.github.com: no such host') });
    const m = await load();
    expect(await m.ghState()).toBe('ok');
    expect(await m.hasGh()).toBe(true);
  });
});
