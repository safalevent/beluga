import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCm } from './fake-cm.js';

/**
 * A Plastic project with no git (Plastic mode), from add to Done: each task a Plastic workspace on
 * its own branch, merged on the server, continued on another computer and forked by a friend, with
 * a fake cm and never git or gh.
 */

// git and gh are written down if anything runs them (nothing should).
const ran = vi.hoisted(() => [] as string[]);
vi.mock('node:child_process', async (importReal) => {
  const real = await importReal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const watched = (cmd: string): boolean => /^(git|gh)(\.exe)?$/i.test(path.basename(String(cmd)));
  const execFile = (cmd: string, ...rest: unknown[]): unknown => {
    if (watched(cmd)) ran.push(cmd);
    return (real.execFile as (...a: unknown[]) => unknown)(cmd, ...rest);
  };
  const realP = (real.execFile as unknown as Record<symbol, (...a: unknown[]) => Promise<unknown>>)[promisify.custom]!;
  Object.assign(execFile, { [promisify.custom]: (cmd: string, ...rest: unknown[]) => (watched(cmd) && ran.push(cmd), realP(cmd, ...rest)) });
  const spawn = (cmd: string, ...rest: unknown[]): unknown => {
    if (watched(cmd)) ran.push(cmd);
    return (real.spawn as (...a: unknown[]) => unknown)(cmd, ...rest);
  };
  return { ...real, default: { ...real, execFile, spawn }, execFile, spawn };
});

const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');
const { isPlasticProject } = await import('../src/workspaces/discovery.js');
const { branchState, boardOptions } = await import('../src/core/branch-state.js');
const { reviewMerge } = await import('../src/workspaces/merge-review.js');
const { Board } = await import('../src/core/board/board.js');
const { BoardWork } = await import('../src/core/board/work.js');
const { Store, initialState } = await import('../src/core/store.js');
const { worktreeMover } = await import('../src/core/worktree-move.js');
const { continueOn } = await import('../src/machines/move.js');
const { API } = await import('../src/ipc/api.js');
const { packFork, placeFork, unpackFork } = await import('../src/core/friend-share/fork.js');
type WorkspaceController = import('../src/core/workspace-controller.js').WorkspaceController;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const REP = 'Cloud Repositories/game@team@example.com';

describe('a Plastic-mode project (no git)', () => {
  it('only a folder with .plastic and no .git, outside Beluga’s own folders, is one', () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-kind-')));
    dirs.push(base);
    const at = (...p: string[]): string => {
      const dir = path.join(base, ...p);
      mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      return dir;
    };
    expect(isPlasticProject(at('game'))).toBe(true);
    const both = at('both');
    mkdirSync(path.join(both, '.git'));
    expect(isPlasticProject(both)).toBe(false);
    expect(isPlasticProject(at('.beluga', 'workspaces', 'task'))).toBe(false);
    expect(isPlasticProject(path.join(base, 'none'))).toBe(false);
  });

  it('is added, makes a task on a child branch, merges it on the server, its board task is Done, and its tasks go to a laptop or a friend', async () => {
    ran.length = 0;
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-native-')));
    dirs.push(base);
    const root = path.join(base, 'code', 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');

    // What the server knows: the task's changesets, and whether its branch is merged.
    let checkedIn: string[] = [];
    let merged = false;
    const { cm, calls } = fakeCm((args, cwd) => {
      if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:7 - head)\n` : `/main/beluga-jump-higher@${REP} (cs:7 - head)\n`;
      if (args[0] === 'status') return 'STATUS 7 game\n';
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'find' && args.some((a) => a.startsWith('--format=cs:'))) return /beluga-jump-higher/.test(args[2]!) ? checkedIn.map((n) => `cs:${n} 2026-12-06T02:18:08 kay Jump higher`).join('\n') : '';
      if (args[0] === 'find') return /beluga-jump-higher/.test(args[2]!) ? checkedIn.join('\n') : '';
      if (args[0] === 'diff' && args.includes('--integration')) return merged ? '' : 'C|"Jump.cs"\n';
      if (args[0] === 'merge' && args.includes('--merge')) {
        merged = true;
        return `Created changeset cs:9@/main@${REP} (mount:'/')\n`;
      }
      if (args[0] === 'merge') return 'The file /Jump.cs#cs:8 was added on source and will be added as result of the merge\n';
      return '';
    });
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');

    // Added as it is: no git anywhere, the main folder's branch read from cm.
    expect(await mgr.plasticCantAdd(root)).toBeUndefined();
    mgr.addProject(root);
    await mgr.refresh();
    const project = () => mgr.list.find((p) => p.root === root)!;
    expect(project().plastic).toMatchObject({ native: true, branch: '/main', toCheckIn: 0 });
    expect(project().base).toBe('/main');

    // Git worktrees can't come in while a task is open (Project Settings › Tasks use).
    const task = await mgr.createWorktree(project().id, 'Jump higher');
    expect(task).toMatchObject({ branch: '/main/beluga-jump-higher', base: '/main', plasticTask: { rep: REP, baseCs: 7 } });
    expect(existsSync(path.join(task.path, '.plastic'))).toBe(true);
    await expect(mgr.setTasksUse(project().id, 'git')).rejects.toThrow();

    // Its agent checked in once: one changeset ahead, Merge leads (a Plastic review when its board says so).
    writeFileSync(path.join(task.path, 'Jump.cs'), 'class Jump {}\n');
    checkedIn = ['8'];
    await mgr.checkPlastic(project().id);
    await mgr.refresh();
    const live = () => project().workspaces.find((w) => w.id === task.id)!;
    expect(live().status).toMatchObject({ ahead: 1, changed: 0 });
    const state = { projects: mgr.list, gh: true, prs: {}, conflicts: {} };
    expect(branchState(state, live())!.steps.map((s) => s.id)).toEqual(['merge', 'plastic_review', 'land_on']);
    const review = boardOptions({ projects: { [project().id]: { plasticFinish: 'review' } } }, live());
    expect(branchState(state, live(), review)!.steps.map((s) => s.id)).toEqual(['plastic_review', 'merge', 'land_on']);

    // The merge sheet: on Plastic, into the branch it began from.
    const sheet = reviewMerge(await mgr.mergePreview(task.id));
    expect(sheet).toMatchObject({ canMerge: true, confirm: 'Merge into /main' });

    const boardStore = new Store(initialState('room'));
    boardStore.dispatch({ type: 'projects', projects: mgr.list });
    const board = new Board({ store: boardStore, dir: null, projectName: (id) => boardStore.getState().projects.find((p) => p.id === id)?.name });
    const work = new BoardWork({ store: boardStore, board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
    const issue = board.create({ projectId: project().id, title: 'Jump higher', status: 'in_progress' }, work.me());
    board.linkWorktree(issue.key, task.id, { branch: task.branch, name: task.name }, work.me());
    board.worktreeInReview(task.id);
    expect(board.need(issue.key).status).toBe('in_review');

    expect(await mgr.merge(task.id)).toMatchObject({ ok: true });
    expect(calls.find((c) => c.args.includes('--merge'))!.args.slice(0, 3)).toEqual(['merge', 'br:/main/beluga-jump-higher', '--to=br:/main']);
    // The main folder was on /main with nothing pending: it follows.
    expect(calls.some((c) => c.cwd === root && c.args[0] === 'update')).toBe(true);
    expect(live().status?.landed).toBe(true);
    expect(branchState({ ...state, projects: mgr.list }, live())).toMatchObject({ kind: 'merged' });
    board.worktreeMerged(task.id);
    expect(board.need(issue.key).status).toBe('done');
    work.stop();

    // A fork starts under /main at the task's changeset; a message's restore point is that changeset,
    // and going back to it is refused now that the task landed (a rewind can't take a merge back).
    const forked = await mgr.fork(task.id, 'Try another way');
    expect(forked).toMatchObject({ branch: '/main/beluga-try-another-way', base: '/main', forkedFrom: task.id, plasticTask: { rep: REP, baseCs: 7 } });
    expect(calls.find((c) => c.args[0] === 'branch' && c.args[2] === 'br:/main/beluga-try-another-way')!.args).toContain('--changeset=cs:7');
    await mgr.markPoint(task.id, 'req-1');
    expect(mgr.plasticPoint(task.id, 'req-1')).toBe(7);
    await expect(mgr.rewindPlasticTask(task.id, 7)).rejects.toThrow(/merged already/);
    expect(calls.some((c) => c.cwd === task.path && c.args[0] === 'changeset')).toBe(false);

    // The same project on a laptop, found by its repository, never by git.
    const laptopRoot = path.join(base, 'laptop', 'game');
    mkdirSync(path.join(laptopRoot, '.plastic'), { recursive: true });
    const there = fakeCm((args) => {
      if (args[0] === 'status' && args[1] === '--header') return `/main@${REP} (cs:9 - head)\n`;
      if (args[0] === 'status') return 'STATUS 9 game\n';
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'find' && args[1] === 'branch') return '/main/beluga-try-another-way\n';
      if (args[0] === 'find') return '8\n';
      return '';
    });
    const laptopStore = new WorkspaceStore(path.join(base, 'laptop-home'));
    laptopStore.saveConfig({ roots: [], projects: [], hidden: [] });
    const laptop = new WorkspaceManager(laptopStore);
    laptop.cm = there.cm;
    laptop.plasticIgnore = path.join(base, 'laptop-ignore.conf');
    laptop.addProject(laptopRoot);
    await laptop.refresh();
    const there1 = () => laptop.list.find((p) => p.root === laptopRoot)!;
    expect(await mgr.remoteOf(project().id)).toBe(`plastic:${REP}`);
    expect((await laptop.projectForRemote(`plastic:${REP}`))?.id).toBe(there1().id);

    // Continue On: the fork goes to the laptop on its own branch, from the server; the desk's folder is archived after.
    const mover = (m: InstanceType<typeof WorkspaceManager>) => {
      const s = new Store(initialState('room'));
      const publish = (): void => void s.dispatch({ type: 'projects', projects: m.list });
      publish();
      const controller = { manager: m, refresh: async () => (await m.refresh(), publish()), archive: async (id: string) => (await m.archive(id), publish(), true) } as unknown as WorkspaceController;
      const w = worktreeMover(s, controller);
      const fns: Record<string, (...a: unknown[]) => unknown> = { 'workspaces.moveCheck': w.check, 'workspaces.movePack': w.packOut, 'workspaces.moveChunk': w.chunk, 'workspaces.moveReceive': w.receive, 'workspaces.moveLand': w.landIn, 'workspaces.moveDone': w.done, 'workspaces.moveUndo': w.undo } as never;
      return { call: async (method: string, ...args: unknown[]) => fns[method]!.apply(w, API[method as keyof typeof API].args.parse(args) as unknown[]) };
    };
    const moved = await continueOn({ from: mover(mgr), to: mover(laptop), workspaceId: forked.id, fromPlace: { name: 'desk' }, toPlace: { name: 'laptop' }, projectThere: async () => there1().id, sleep: async () => undefined });
    // It began at cs:7 on the desk, though the laptop's folder opens at cs:9: "behind" counts from 7.
    expect(laptop.find(moved)).toMatchObject({ branch: '/main/beluga-try-another-way', continuedFrom: 'desk', plasticTask: { rep: REP, baseCs: 7 } });
    expect(there.calls.some((c) => c.args[0] === 'branch')).toBe(false);
    expect(mgr.find(forked.id)?.archived).toBe(true);

    // A friend's fork of the task: their pending work as a pack, their task on a new branch at its changeset.
    const out = path.join(base, 'outbox');
    const packed = await packFork({ id: 'f1', dir: task.path, name: task.name, branch: task.branch!, history: [], have: [], out, plastic: { cm, rep: REP, base: '/main', baseCs: 7, cs: 8 } });
    const got = await unpackFork(await readFile(path.join(out, packed.file)), path.join(base, 'unpacked'));
    const friendFork = await laptop.plasticTaskFrom(there1().id, 'Their take', { branch: got.meta.branch, ...got.meta.plastic! });
    await placeFork(friendFork.path, got, 'kay');
    expect(there.calls.find((c) => c.args[0] === 'branch')!.args).toContain('--changeset=cs:8');
    // Run here: their task's newest changeset, on a branch of yours, found again next time.
    const helping = await laptop.plasticTaskFrom(there1().id, 'Help', { branch: '/main/beluga-jump-higher' });
    expect(helping.plasticTask).toMatchObject({ from: '/main/beluga-jump-higher' });
    expect(there.calls.filter((c) => c.args[0] === 'branch').at(-1)!.args).toContain('--changeset=cs:8');

    expect(ran).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(['.plastic', 'Main.cs']);
  });
});
