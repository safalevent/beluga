import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { carryThreadWork } from '../src/workspaces/thread-carry.js';
import { threadBatchLine, workLines } from '../src/core/threads/model.js';

/**
 * BLG-1614: a worktree thread's commits go back to its parent's branch when its result does. A
 * conflict changes nothing; work that can't come back is reported as not shipped.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' }).toString().trim();

function repo(): { root: string; parent: string; child: string } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-carry-')));
  dirs.push(base);
  const root = path.join(base, 'app');
  execFileSync('git', ['init', '-b', 'main', root], { stdio: 'pipe' });
  // Beluga's own merge commit needs a name on a computer with none (CI).
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  writeFileSync(path.join(root, 'a.txt'), 'one\n');
  sh(root, 'add', '.');
  sh(root, 'commit', '-m', 'first');
  const parent = path.join(base, 'parent');
  const child = path.join(base, 'child');
  sh(root, 'worktree', 'add', '-b', 'beluga/parent', parent, 'main');
  sh(root, 'worktree', 'add', '-b', 'beluga/child', child, 'beluga/parent');
  return { root, parent, child };
}

const sides = (r: ReturnType<typeof repo>) => ({
  child: { path: r.child, projectRoot: r.root, projectName: 'app', branch: 'beluga/child', name: 'child' },
  parent: { path: r.parent, projectRoot: r.root, projectName: 'app', branch: 'beluga/parent' },
  base: 'main',
  busy: () => false,
});

describe('carryThreadWork', () => {
  it('merges the thread’s commits into the parent’s branch', async () => {
    const r = repo();
    writeFileSync(path.join(r.child, 'b.txt'), 'two\n');
    sh(r.child, 'add', '.');
    sh(r.child, 'commit', '-m', 'thread work');
    const work = await carryThreadWork(sides(r));
    expect(work).toMatchObject({ commits: 1, uncommitted: 0, pushed: false, back: { kind: 'merged', into: 'beluga/parent' } });
    expect(readFileSync(path.join(r.parent, 'b.txt'), 'utf8')).toBe('two\n');
    expect(workLines(work)[0]).toContain('Beluga merged its 1 commit');
  });

  it('changes nothing in the parent when the merge conflicts', async () => {
    const r = repo();
    writeFileSync(path.join(r.child, 'a.txt'), 'child\n');
    sh(r.child, 'commit', '-am', 'child edit');
    writeFileSync(path.join(r.parent, 'a.txt'), 'parent\n');
    sh(r.parent, 'commit', '-am', 'parent edit');
    const head = sh(r.parent, 'rev-parse', 'HEAD');
    const work = await carryThreadWork(sides(r));
    expect(work?.back).toEqual({ kind: 'conflict', into: 'beluga/parent', files: ['a.txt'] });
    expect(sh(r.parent, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(r.parent, 'status', '--porcelain')).toBe('');
    expect(workLines(work)[0]).toContain('are NOT on your branch');
  });

  it('leaves the parent alone while its turn runs', async () => {
    const r = repo();
    writeFileSync(path.join(r.child, 'b.txt'), 'two\n');
    sh(r.child, 'add', '.');
    sh(r.child, 'commit', '-m', 'thread work');
    const work = await carryThreadWork({ ...sides(r), busy: () => true });
    expect(work?.back.kind).toBe('refused');
    expect(sh(r.parent, 'log', '--oneline').split('\n')).toHaveLength(1);
  });

  it('reports work that cannot come back, and uncommitted files, as not shipped', async () => {
    const r = repo();
    writeFileSync(path.join(r.child, 'b.txt'), 'two\n');
    sh(r.child, 'add', '.');
    sh(r.child, 'commit', '-m', 'thread work');
    writeFileSync(path.join(r.child, 'c.txt'), 'loose\n');
    const { parent: _, ...apart } = sides(r);
    const work = await carryThreadWork(apart);
    expect(work).toMatchObject({ commits: 1, uncommitted: 1, back: { kind: 'apart' } });
    const lines = workLines(work);
    expect(lines[0]).toContain('NOT shipped');
    expect(lines[1]).toContain('1 uncommitted file');
    expect(threadBatchLine([{ id: 'x', title: 'child', agent: 'Claude', state: 'done', summary: '', ...(work ? { work } : {}) }])).toContain('1 with work not shipped yet');
  });
});
