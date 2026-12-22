import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';
import { BODY, setup } from './plan-repos-kit.js';

/** A plan across two real repositories: its branch, its milestone's work and main, in each of them. */

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
const commit = (dir: string, file: string, text: string): void => {
  writeFileSync(path.join(dir, file), text);
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-qm', `${file}: ${text.trim()}`);
};

const bases: string[] = [];
afterEach(() => bases.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function twoRepos() {
  const base = mkdtempSync(path.join(os.tmpdir(), 'plan-repos-'));
  bases.push(base);
  const dirs = { 'bob-api': path.join(base, 'code', 'bob-api'), 'bob-web': path.join(base, 'code', 'bob-web') };
  for (const dir of Object.values(dirs)) {
    mkdirSync(dir, { recursive: true });
    sh(dir, 'init', '-q', '-b', 'main');
    sh(dir, 'config', 'user.email', 't@t');
    sh(dir, 'config', 'user.name', 'Tess');
    sh(dir, 'config', 'core.autocrlf', 'false');
    commit(dir, 'shared.txt', 'one\n');
  }
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  const manager = new WorkspaceManager(store);
  await manager.refresh();
  return { dirs, manager, store };
}

describe('a worktree made just before Beluga stopped', () => {
  it('gets the record it missed instead of a second one; one with work in it, or with a record, is left alone', async () => {
    const { dirs, manager, store } = await twoRepos();
    const project = manager.list.find((p) => p.name === 'bob-web')!.id;
    const [whole, worked, kept] = [await manager.createWorktree(project, 'join'), await manager.createWorktree(project, 'worked'), await manager.createWorktree(project, 'kept')];
    writeFileSync(path.join(worked.path, 'mine.txt'), 'mine\n');
    // Stopped before the first two were recorded.
    store.saveRecords(store.loadRecords().filter((r) => r.id === kept.id));
    const next = new WorkspaceManager(store);
    await next.refresh();
    expect(await next.takeHalfMade(project, 'worked', 'wt-b')).toBeUndefined();
    expect(await next.takeHalfMade(project, 'kept', 'wt-c')).toBeUndefined();
    expect(await next.takeHalfMade(project, 'join', 'wt-a')).toMatchObject({ id: 'wt-a', path: whole.path, branch: whole.branch, external: false });
    expect(await next.takeHalfMade(project, 'join', 'wt-d')).toBeUndefined();
    expect(sh(dirs['bob-web'], 'worktree', 'list').trim().split('\n')).toHaveLength(4);
  });
});

describe('a plan across two repositories', () => {
  it('has its branch in both, merges a milestone’s work into each, and a conflict with main in one is fixed there before it all lands', async () => {
    const { dirs, manager } = await twoRepos();
    const t = setup({ manager });
    // Opened with no project: each task says where it runs.
    const plan = await t.work.create({ goal: 'Passkeys', autonomy: 'gated' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ api: 'bob-api', web: 'bob-web' }));
    t.work.approve(plan.id);
    const now = () => t.plans.need(plan.id);
    await waitFor(() => now().runs.m1?.agent?.along?.length);
    const branch = now().branch!;
    for (const dir of Object.values(dirs)) expect(sh(dir, 'rev-parse', branch)).toBe(sh(dir, 'rev-parse', 'main'));

    // Its agent's work, in a worktree of each repository.
    const issues = t.board.list().filter((i) => i.plan?.id === plan.id);
    for (const i of issues) {
      const name = i.title === 'Passkey button' ? 'bob-web' : 'bob-api';
      commit(manager.find(i.worktrees.at(-1)!)!.path, 'shared.txt', `${name} with passkeys\n`);
      t.board.update(i.id, { status: 'in_review' }, t.boardWork.myClaude());
    }
    // Meanwhile main moved on in the second one, on the same line.
    commit(dirs['bob-web'], 'shared.txt', 'two\n');

    t.work.pass(plan.id, 'm1');
    await waitFor(() => now().runs.m1?.passedAt);
    for (const [name, dir] of Object.entries(dirs)) expect(sh(dir, 'show', `${branch}:shared.txt`)).toBe(`${name} with passkeys\n`);

    const web = manager.list.find((p) => p.name === 'bob-web')!.id;
    await t.work.bringInMain(plan.id);
    const conflict = now().along?.[web]?.mainMerge?.conflict;
    expect(conflict).toMatchObject({ files: ['shared.txt'] });
    expect(Object.entries(now().along ?? {}).filter(([, a]) => a.mainMerge).map(([p]) => p)).toEqual([web]);
    // The plan's agent is let into that folder, and told which repository it is.
    expect(t.fixing.get(plan.home)).toBe(conflict!.dir);
    expect(t.asked.at(-1)).toMatchObject({ channel: plan.home, prompt: expect.stringContaining('bob-web') });

    writeFileSync(path.join(conflict!.dir, 'shared.txt'), 'two with passkeys\n');
    await t.work.bringInMain(plan.id);
    expect(now().along?.[web]?.mainMerge).toBeUndefined();
    expect(t.fixing.size).toBe(0);

    await t.work.mergeLocal(plan.id);
    expect(sh(dirs['bob-api'], 'show', 'main:shared.txt')).toBe('bob-api with passkeys\n');
    expect(sh(dirs['bob-web'], 'show', 'main:shared.txt')).toBe('two with passkeys\n');
    expect(now().shipped).toMatchObject({ how: 'local' });
    expect(issues.map((i) => t.board.need(i.id).status)).toEqual(['done', 'done']);
    t.work.stop();
  }, 30_000);
});
