import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideTool, denyReason, PLASTIC_PENDING_REASON, PLASTIC_TASK_REASON } from '../src/agent/policy.js';
import { isSyncMainCommand, syncProbes } from '../src/agent/sync-main.js';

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

  it('may update and undo one file it set aside, and never check in or merge', () => {
    expect(isSyncMainCommand('cm update --dontmerge', syncMain)).toBe(true);
    // A plain update opens Plastic's Mergetool window on a file changed on both sides (B22-44).
    expect(isSyncMainCommand('cm update', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm undo src/a.cs', syncMain)).toBe(true);
    expect(isSyncMainCommand('cm undo src/b.cs', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm undo src/a.cs src/b.cs', syncMain)).toBe(false);
    // A file you deleted is deleted again after the update, only once its copy is set aside.
    expect(isSyncMainCommand('cm remove src/a.cs', syncMain)).toBe(true);
    expect(isSyncMainCommand('cm rm src/b.cs', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm checkin src/a.cs -c "x"', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm merge br:/main/x', syncMain)).toBe(false);
    expect(isSyncMainCommand('git add -A', syncMain)).toBe(false);
  });

  it('may run the steps its prompt gives: list what is new, and compare one file as text (BF-3)', () => {
    expect(isSyncMainCommand('cm diff cs:3 cs:4 --format="{status} {path}"', syncMain)).toBe(true);
    expect(isSyncMainCommand('cm diff cs:3 cs:4 --format="{status} $(rm -rf x)"', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm cat src/a.cs#cs:4 --file=.beluga/scratch/src/a.cs.theirs', syncMain)).toBe(true);
    expect(decideTool('Bash', { command: 'git diff --no-index .beluga/scratch/src/a.cs.theirs src/a.cs' }, ctx)).not.toBe('deny');
  });
});

describe('a Plastic task’s agent', () => {
  const ctx = { cwd: '/w/task', roots: ['/w/task'], autoEdit: true, scope: 'full' as const, plasticTask: true };
  const bash = (command: string, c: object = ctx) => decideTool('Bash', { command }, c as typeof ctx);

  it('is refused the cm commands Beluga runs itself', () => {
    for (const verb of ['switch', 'update', 'undo /elsewhere', 'merge', 'branch', 'changeset', 'fu', 'fast-update', 'partial update', 'workspace delete', 'wk delete', 'rmrep', 'label', 'shelve', 'lock']) expect(bash(`cm ${verb} x`)).toBe('deny');
    expect(bash('cm status && "cm" switch br:/main')).toBe('deny');
    expect(bash('"C:\\Program Files\\PlasticSCM5\\client\\cm.exe" update')).toBe('deny');
    expect(bash('/opt/plasticscm5/client/cm update')).toBe('deny');
    expect(bash('c\\m update')).toBe('deny');
    for (const ok of ['cm status', 'cm diff cs:3 cs:4', 'cm add a.cs', 'cm find changeset', 'cm cat a.cs', 'cm ls']) expect(bash(ok)).not.toBe('deny');
    expect(denyReason('Bash', { command: 'cm update' }, ctx)).toBe(PLASTIC_TASK_REASON);
    expect(bash('cm checkin --all --private -c="update the docs"')).not.toBe('deny');
    expect(bash('cm update', { ...ctx, plasticTask: false })).not.toBe('deny');
  });

  it('may annotate, see locks and file info, diff changesets and undo its own changes, only in its folder (B2-84)', () => {
    const pending = { ...ctx, plasticTask: 'pending' as const };
    for (const look of ['cm annotate a.cs', 'cm blame "scenes/main level.tscn"', 'cm fileinfo a.cs', 'cm lock list', 'cm lock ls', 'cm diff cs:3 cs:4', 'cm diff br:/main br:/main/t']) {
      expect(bash(look), look).not.toBe('deny');
      expect(bash(look, pending), look).not.toBe('deny');
    }
    for (const undo of ['cm undo a.cs', 'cm undo -r .', 'cm unco "scenes/main level.tscn"', 'cm undo', 'cm undo /w/task/a.cs', 'cm status && cm undo scenes/a.tscn']) expect(bash(undo), undo).not.toBe('deny');
    for (const out of ['cm undo ../other/a.cs', 'cm undo /w/other/a.cs', 'cm undo a.cs ../b.cs', 'c\\m undo /w/other', '"cm" unco ".."']) {
      expect(bash(out), out).toBe('deny');
      expect(denyReason('Bash', { command: out }, ctx), out).toBe(PLASTIC_TASK_REASON);
    }
    // Locks are Beluga's and the owner's: only the list.
    for (const lock of ['cm lock unlock a.png', 'cm lock a.png']) expect(bash(lock), lock).toBe('deny');
    // Pending changes mode keeps its extra refusals: no check-in, and no undo (the owner's pending work is in this folder too).
    for (const no of ['cm checkin --all -c="x"', 'cm ci a.cs', 'cm undo a.cs']) {
      expect(bash(no, pending), no).toBe('deny');
      expect(denyReason('Bash', { command: no }, pending), no).toBe(PLASTIC_PENDING_REASON);
    }
  });

  it('judges Claude Code’s PowerShell tool as it judges Bash (B2-84: `cm switch` ran through it on Windows)', () => {
    const ps = (command: string, c: object = ctx) => decideTool('PowerShell', { command }, c as typeof ctx);
    for (const no of ['cm switch /main; "EXIT=$LASTEXITCODE"', 'cm merge br:/main/x', 'cm shelveset create -c=x', 'cm undo ../other/a.cs']) {
      expect(ps(no), no).toBe('deny');
      expect(denyReason('PowerShell', { command: no }, ctx), no).toBe(PLASTIC_TASK_REASON);
    }
    for (const ok of ['cm annotate scripts/player.gd | Select-Object -First 5', 'cm undo scripts\\player.gd; "EXIT=$LASTEXITCODE"', 'cm lock list']) expect(ps(ok), ok).not.toBe('deny');
    // The read-only main folder too: a PowerShell write there is refused as a Bash one is.
    const main = { cwd: '/w/main', roots: ['/w/main'], autoEdit: true, scope: 'full' as const, askOnly: true };
    expect(ps('Remove-Item a.cs', main)).toBe('deny');
    expect(bash('rm a.cs', main)).toBe('deny');
  });
});
