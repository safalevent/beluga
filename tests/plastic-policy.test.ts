import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideTool, denyReason, PLASTIC_TASK_REASON } from '../src/agent/policy.js';
import { buildPlasticTaskAppend } from '../src/agent/prompt.js';
import { isSyncMainCommand, PLASTIC_MAIN_REASON, syncProbes } from '../src/agent/sync-main.js';

describe('a Plastic sync run in a git-worktrees project', () => {
  const scope = { branch: 'main', upstream: 'Plastic /main', plastic: true, midOperation: () => false };

  it('checks in only named paths, never everything pending', () => {
    expect(isSyncMainCommand('cm checkin --all --private -c "fix"', scope)).toBe(false);
    expect(isSyncMainCommand('cm ci -c="fix"', scope)).toBe(false);
    expect(isSyncMainCommand('cm checkin . --all --private', scope)).toBe(false);
    expect(isSyncMainCommand('cm checkin src/a.cs src/b.cs --all --private -c "fix"', scope)).toBe(true);
  });

  it('commits named paths only, unless a merge is in progress', () => {
    expect(isSyncMainCommand('git commit -m x', scope)).toBe(false);
    expect(isSyncMainCommand('git commit -m x -- src/a.cs', scope)).toBe(true);
    expect(isSyncMainCommand('git commit --no-edit', { ...scope, midOperation: () => true })).toBe(true);
  });

  it('names files only: never the folder, a folder in it, a path out of it, a root or a pattern', () => {
    const folders = { ...scope, folder: (p: string) => p === 'src' };
    for (const p of ['.', '.\\', './', '..', '../x.cs', 'src/../..', '/', '/etc/x', 'C:\\game\\a.cs', '*', "'*.cs'", 'src/', 'src', ':(glob)*']) {
      expect(isSyncMainCommand(`git add ${p}`, folders)).toBe(false);
      expect(isSyncMainCommand(`git commit -m x -- ${p}`, folders)).toBe(false);
      expect(isSyncMainCommand(`cm checkin ${p} -c "x"`, folders)).toBe(false);
    }
    expect(isSyncMainCommand('git add src/a.cs', folders)).toBe(true);
    expect(isSyncMainCommand('cm checkin src/a.cs -c "x"', folders)).toBe(true);
  });
});

describe('the Update-from-Plastic run (no git)', () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-main-')));
  mkdirSync(path.join(dir, '.beluga', 'scratch', 'src'), { recursive: true });
  writeFileSync(path.join(dir, '.beluga', 'scratch', 'src', 'a.cs'), 'mine\n');
  const syncMain = syncProbes(dir, { branch: '/main', upstream: 'Plastic /main', plastic: true, native: true });
  const ctx = { cwd: dir, roots: [dir], autoEdit: true, scope: 'full' as const, askOnly: true, syncMain };
  const write = (file: string) => decideTool('Write', { file_path: path.join(dir, file), content: 'x' }, ctx);

  it('may update and undo one file it set aside, and never check in or merge', () => {
    expect(isSyncMainCommand('cm update', syncMain)).toBe(true);
    expect(isSyncMainCommand('cm undo src/a.cs', syncMain)).toBe(true);
    expect(isSyncMainCommand('cm undo src/b.cs', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm undo src/a.cs src/b.cs', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm checkin src/a.cs -c "x"', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm merge br:/main/x', syncMain)).toBe(false);
    expect(isSyncMainCommand('git add -A', syncMain)).toBe(false);
  });

  it('writes under .beluga/scratch and to set-aside files only', () => {
    expect(write('.beluga/scratch/src/b.cs')).toBe('allow');
    expect(write('src/a.cs')).toBe('allow');
    expect(write('src/b.cs')).toBe('deny');
    expect(denyReason('Bash', { command: 'cm checkin src/a.cs' }, ctx)).toBe(PLASTIC_MAIN_REASON);
  });
});

describe('a Plastic task’s agent', () => {
  const ctx = { cwd: '/w/task', roots: ['/w/task'], autoEdit: true, scope: 'full' as const, plasticTask: true };
  const bash = (command: string, c: object = ctx) => decideTool('Bash', { command }, c as typeof ctx);

  it('is refused the cm commands Beluga runs itself', () => {
    for (const verb of ['switch', 'update', 'undo', 'merge', 'branch', 'changeset', 'fu', 'fast-update', 'partial update', 'workspace delete', 'wk delete', 'rmrep', 'label', 'shelve', 'lock']) expect(bash(`cm ${verb} x`)).toBe('deny');
    expect(bash('cm status && "cm" undo a.cs')).toBe('deny');
    expect(bash('"C:\\Program Files\\PlasticSCM5\\client\\cm.exe" update')).toBe('deny');
    expect(bash('/opt/plasticscm5/client/cm update')).toBe('deny');
    expect(bash('c\\m update')).toBe('deny');
    for (const ok of ['cm status', 'cm diff a.cs', 'cm add a.cs', 'cm find changeset', 'cm cat a.cs', 'cm ls']) expect(bash(ok)).not.toBe('deny');
    expect(denyReason('Bash', { command: 'cm update' }, ctx)).toBe(PLASTIC_TASK_REASON);
    expect(bash('cm checkin --all --private -c="update the docs"')).not.toBe('deny');
    expect(bash('cm update', { ...ctx, plasticTask: false })).not.toBe('deny');
  });

  it('is told the truth about check-ins and sub-agents', () => {
    const text = buildPlasticTaskAppend({ branch: '/main/t', into: '/main' });
    expect(text).not.toMatch(/leave out/i);
    expect(text).toMatch(/--all --private/);
    expect(text).toMatch(/no worktree isolation/i);
    // Its branch gets the task's name once Beluga names the task (B2-81): the agent must not report that as a surprise.
    expect(text).toMatch(/renames this branch/);
    expect(buildPlasticTaskAppend({ branch: '/main', into: '/main', pending: true })).not.toMatch(/renames this branch/);
  });
});
