import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { branchState } from '../src/core/branch-state.js';
import type { PullRequest } from '../src/core/work-store.js';
import { status } from '../src/workspaces/git.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

const ws = (over: Partial<Workspace> = {}): Workspace => ({ id: 'w1', projectRoot: '/r', projectId: 'p1', name: 'w', path: '/r/w', kind: 'worktree', createdAt: 0, branch: 'feat/x', base: 'main', external: false, status: { changed: 0, ahead: 2, behind: 0 }, ...over });
const project = (w: Workspace, sync?: Project['sync']): Project => ({ id: 'p1', name: 'app', root: '/r', base: 'main', workspaces: [w], ...(sync ? { sync } : {}) });
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ number: 12, url: 'u', state: 'OPEN', title: 't', draft: false, checks: 'passing', ...over });
const at = (w: Workspace, p?: PullRequest, extra: { gh?: boolean; conflicts?: string[] } = {}) =>
  branchState({ projects: [project(w)], gh: extra.gh ?? true, prs: p ? { [w.id]: p } : {}, conflicts: extra.conflicts ? { [w.id]: extra.conflicts } : {} }, w);

describe('branchState', () => {
  it('after Continue After Merge, the done PR’s commits in the base are nothing new, not Merged again', () => {
    const w = ws({ prDone: 12, status: { changed: 0, ahead: 3, behind: 0, landed: true } });
    const b = at(w)!;
    expect([b.kind, b.label]).toEqual(['clean', 'No changes']);
    expect(b.detail).toContain('PR #12');
    // New work since shows as such.
    expect(at(ws({ prDone: 12, status: { changed: 2, ahead: 3, behind: 0, landed: true } }))?.kind).toBe('uncommitted');
    expect(at(ws({ prDone: 12, status: { changed: 0, ahead: 4, behind: 0 } }))?.kind).toBe('unshipped');
  });

  it('an open PR GitHub can merge is Ready to merge, merged in one click', () => {
    const b = at(ws(), pr())!;
    expect([b.kind, b.tone, b.steps[0]?.id]).toEqual(['ready', 'ok', 'merge_pr']);
    expect(b.steps[0]?.claude).toBeUndefined();
  });

  it('Ready to merge with uncommitted changes: Commit leads, so a green Merge never leaves them out', () => {
    const b = at(ws({ status: { changed: 2, ahead: 1, behind: 0 } }), pr())!;
    expect([b.kind, b.steps[0]?.id, b.steps[1]?.id]).toEqual(['ready', 'commit', 'merge_pr']);
    // Pinned Merge too: it leads again once nothing is left out.
    const pinned = (changed: number) => branchState({ projects: [], gh: true, prs: { w1: pr() }, conflicts: {} }, ws({ status: { changed, ahead: 1, behind: 0 } }), { pins: { ready: 'merge_pr' } })!.steps[0]?.id;
    expect(pinned(2)).toBe('commit');
    expect(pinned(0)).toBe('merge_pr');
  });

  it('no PR: on GitHub Create PR opens one straight away (Claude’s ways under it); without GitHub it merges here', () => {
    const b = at(ws())!;
    expect(b.steps.map((s) => s.id)).toEqual(['pr', 'pr_claude', 'pr_draft', 'merge', 'land_on']);
    expect([b.steps[0]?.label, b.steps[0]?.claude]).toEqual(['Create PR', undefined]);
    expect(at(ws({ status: { changed: 2, ahead: 0, behind: 0 } }))?.steps.map((s) => s.id)).toEqual(['pr', 'pr_claude', 'pr_draft', 'merge', 'commit', 'land_on']);
    const local = at(ws(), undefined, { gh: false })!;
    expect([local.label, local.steps[0]?.id]).toEqual(['Ready to merge', 'merge']);
  });
});

describe('merging into main here and on GitHub (BLG-1201)', () => {
  const sync = (over: Partial<NonNullable<Project['sync']>> = {}): NonNullable<Project['sync']> => ({ branch: 'main', upstream: 'origin/main', remote: 'origin', local: true, ahead: 0, behind: 0, current: 'main', onDefault: true, dirty: 0, ...over });
  const atSync = (w: Workspace, s: NonNullable<Project['sync']>, p?: PullRequest) => branchState({ projects: [project(w, s)], gh: true, prs: p ? { [w.id]: p } : {}, conflicts: {} }, w);

  it('a Delete pin never leads while deleting would lose work', () => {
    const w = ws({ base: 'origin/main', status: { changed: 2, ahead: 0, behind: 0 } });
    const merged = (status: Workspace['status']) =>
      branchState({ projects: [project(w, sync())], gh: true, prs: { [w.id]: pr({ state: 'MERGED' }) }, conflicts: {} }, { ...w, status }, { pins: { merged: 'delete' } })!.steps[0]?.id;
    // New work since the merge: it isn't done, so Continue After Merge leads, not Archive or Delete.
    expect(merged({ changed: 2, ahead: 0, behind: 0 })).toBe('continue_after_merge');
    expect(merged({ changed: 0, ahead: 1, behind: 0, unpushed: 1 })).toBe('continue_after_merge');
    expect(merged({ changed: 0, ahead: 0, behind: 0 })).toBe('delete');
    // No pin: the same.
    expect(branchState({ projects: [project(w, sync())], gh: true, prs: { [w.id]: pr({ state: 'MERGED' }) }, conflicts: {} }, w)!.steps[0]?.id).toBe('continue_after_merge');
    // Another pin is kept: Continue After Merge carries the changes on.
    expect(branchState({ projects: [project(w, sync())], gh: true, prs: { [w.id]: pr({ state: 'MERGED' }) }, conflicts: {} }, w, { pins: { merged: 'continue_after_merge' } })!.steps[0]?.id).toBe('continue_after_merge');
  });

  it('merged here only: Push main leads; merged in both places: Archive stays', () => {
    const w = ws({ base: 'origin/main', status: { changed: 0, ahead: 2, behind: 0, landed: true } });
    const local = atSync(w, sync({ ahead: 1 }))!;
    expect(local.label).toBe('Not on origin/main yet');
    expect(local.steps[0]?.id).toBe('push_main');
    const done = atSync(w, sync())!;
    expect([done.label, done.steps[0]?.id]).toEqual(['Merged', 'archive']);
  });

  it('merged with no PR and now all in main (nothing ahead): Merged with Archive, not No changes', () => {
    const w = ws({ base: 'origin/main', mergedHead: 'abc', status: { changed: 0, ahead: 0, behind: 0 } });
    expect([atSync(w, sync())?.label, atSync(w, sync())?.steps[0]?.id]).toEqual(['Merged', 'archive']);
    // Pushed to GitHub, main here not updated yet: Update main leads.
    expect(atSync(w, sync({ behind: 1 }))?.steps[0]?.id).toBe('update_main');
    // A fresh branch with nothing on it stays No changes; so does one continued after its PR.
    expect(atSync(ws({ status: { changed: 0, ahead: 0, behind: 0 } }), sync())?.label).toBe('No changes');
    expect(atSync(ws({ mergedHead: 'abc', prDone: 3, status: { changed: 0, ahead: 0, behind: 0 } }), sync())?.label).toBe('No changes');
  });
});

describe('status notices work merged outside Beluga', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
  const setup = () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-landed-'));
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'a.txt'), 'one\n');
    git('add', '.');
    git('commit', '-qm', 'one');
    git('checkout', '-qb', 'feat');
    writeFileSync(path.join(dir, 'b.txt'), 'two\n');
    git('add', '.');
    git('commit', '-qm', 'two');
    writeFileSync(path.join(dir, 'b.txt'), 'three\n');
    git('commit', '-qam', 'three');
  };

  it('base on a remote (origin/main), merged into main here only: landed', async () => {
    setup();
    git('update-ref', 'refs/remotes/origin/main', 'main');
    expect((await status(dir, 'origin/main')).landed).toBeUndefined();
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge feat', 'feat');
    git('checkout', '-q', 'feat');
    const st = await status(dir, 'origin/main');
    expect([st.ahead, st.landed]).toEqual([2, true]);
  });

  it('squash-merged into the base: landed', async () => {
    setup();
    git('checkout', '-q', 'main');
    git('merge', '-q', '--squash', 'feat');
    git('commit', '-qm', 'squashed');
    git('checkout', '-q', 'feat');
    const st = await status(dir, 'main');
    expect([st.ahead, st.landed]).toEqual([2, true]);
  });
});
