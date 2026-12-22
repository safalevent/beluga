import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import type { PlanPr } from '../src/core/plans/model.js';
import { type PlanGit, planGitOf } from '../src/core/plans/plan-git.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork, type PlansWorkDeps } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { PlanDone } from '../src/shared/plan-done.js';
import type { WorkspaceController, WorktreeEvent } from '../src/core/workspace-controller.js';
import type { WorkspaceManager } from '../src/workspaces/manager.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** Plans across a few projects, for their tests: three projects, chats in and out of them, and a git that says what it was asked. */

export const ws = (id: string, projectId: string, name: string, kind: 'chat' | 'worktree'): Workspace =>
  ({ id, projectId, name, path: `/code/${projectId}/${name}`, kind, projectRoot: `/code/${projectId}`, branch: `b/${name}`, createdAt: 0, external: false, askOnly: kind === 'chat' }) as unknown as Workspace;
export const project = (id: string, name: string): Project => ({ id, name, root: `/code/${id}`, base: 'main', workspaces: [] });

export const tick = async (n = 6): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

/** A fake git that says which project each call was for. */
export function fakeGit() {
  const log = { ensured: [] as string[], merged: [] as string[], retired: [] as string[], local: [] as string[], opened: [] as string[], merges: [] as string[] };
  const prs = new Map<string, PlanPr>();
  let n = 0;
  const git: PlanGit = {
    ensureBranch: async (p, b) => (log.ensured.push(`${p}:${b}`), { made: true }),
    mergeInto: async (p, into, branches) => (log.merged.push(`${p}:${into}<-${branches.join(',')}`), { ok: true, branch: into }),
    inMain: async () => false,
    retire: async (p, ws) => void log.retired.push(`${p}:${ws ?? ''}`),
    findPr: async (p) => prs.get(p),
    openPr: async (p, _b, title) => {
      log.opened.push(p);
      const pr: PlanPr = { number: ++n, url: `https://github.com/bob/${p}/pull/${n}`, state: 'OPEN', title, draft: false, checks: 'pending' };
      prs.set(p, pr);
      return pr;
    },
    push: async () => undefined,
    mainRef: async () => 'origin/main',
    mergePr: async (p) => {
      log.merges.push(p);
      prs.set(p, { ...prs.get(p)!, state: 'MERGED' });
    },
    mergeLocal: async (p) => (log.local.push(p), { ok: true }),
  };
  return { git, log, prs };
}

export interface KitOptions {
  readonly git?: PlanGit;
  readonly workers?: PlansWorkDeps['workers'];
  readonly combine?: PlansWorkDeps['combine'];
  /** Each project's last step (beluga.json "planDone"). */
  readonly planDone?: Readonly<Record<string, PlanDone>>;
  readonly chatPlans?: boolean;
  /** Real repositories in place of the made-up ones: worktrees are made in them. */
  readonly manager?: WorkspaceManager;
  /** Held (or failed) before a worktree is made: a slow checkout, a full disk. */
  readonly making?: (projectId: string) => Promise<void>;
  /** Where plans.json is kept (default: memory only). */
  readonly dir?: string;
}

export function setup(opts: KitOptions = {}) {
  const store = new Store(initialState('room', 'ask', { chatPlans: opts.chatPlans ?? false }));
  const withStep = (p: Project): Project => (opts.planDone?.[p.id] ? { ...p, scripts: { planDone: opts.planDone[p.id] } as Project['scripts'] } : p);
  store.dispatch({ type: 'projects', projects: [...(opts.manager?.list.filter((p) => p.root).map((p) => ({ ...p, workspaces: [] })) ?? [project('api', 'bob-api'), project('web', 'bob-web'), project('app', 'bob-app')].map(withStep)), { ...project('chats', 'Chats'), root: '', base: '' }] });
  const made: Array<{ projectId: string; name: string; base?: string }> = [];
  let n = 0;
  /** Where each chat may edit to fix a conflict. */
  const fixing = new Map<string, string>();
  const add = (w: Workspace): void => store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  const worktreeListeners = new Set<(e: WorktreeEvent) => void>();
  const controller = {
    onWorktree: (l: (e: WorktreeEvent) => void) => (worktreeListeners.add(l), () => void worktreeListeners.delete(l)),
    newWorktree: async (projectId: string, name: string, at: { base?: string; id?: string } = {}) => {
      made.push({ projectId, name, ...(at.base ? { base: at.base } : {}) });
      // Its row shows while it's made, as the real one's does: a change the plans hear of.
      store.dispatch({ type: 'projects', projects: [...store.getState().projects] });
      await opts.making?.(projectId);
      const w = (await opts.manager?.createWorktree(projectId, name, at.base, at.id ? { id: at.id } : {})) ?? ws(at.id ?? `w${++n}`, projectId, name, 'worktree');
      add(w);
      return w;
    },
    newChat: async (projectId: string, title: string) => {
      const w = ws(`c${++n}`, projectId, title, 'chat');
      add(w);
      return w;
    },
    renameChat: async () => undefined,
    allowFixup: (channel: string, dir?: string) => void (dir ? fixing.set(channel, dir) : fixing.delete(channel)),
    archive: async () => true, retire: async () => true,
    manager: { setAgent: () => undefined, newWorktreeId: () => `w${++n}`, find: (id: string) => store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id) },
  } as unknown as WorkspaceController;
  const asked: Array<{ prompt: string; channel: string }> = [];
  const folders: string[] = [];
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: opts.dir ?? null, saveDelayMs: 0 });
  const make = (): PlansWork => new PlansWork({ store, plans, board: boardWork, controller, askClaude: (prompt, channel) => void asked.push({ prompt, channel }), intend: () => undefined, delayMs: 0, git: opts.git ?? (opts.manager ? planGitOf({ manager: opts.manager, archive: async () => true } as unknown as WorkspaceController) : null), ...(opts.workers ? { workers: opts.workers } : {}), ...(opts.combine ? { combine: opts.combine } : {}),
    // What launch.ts does: a new git project from the name, added to your projects.
    newProject: async (name) => {
      folders.push(name);
      store.dispatch({ type: 'projects', projects: [...store.getState().projects, project(`own-${name}`, name)] });
      return `own-${name}`;
    },
  });
  const work = make();
  return { store, plans, work, /** Another of it over the same plans and board: Beluga started again (stop the first one's pilot). */ restarted: make, worktreeEvent: (e: WorktreeEvent) => worktreeListeners.forEach((l) => l(e)), newChat: controller.newChat as (projectId: string, title: string) => Promise<Workspace>, made, asked, folders, fixing, boardWork, board, add };
}

export const BODY = (projects: { api?: string; web?: string } = {}): BodyInput => ({
  title: 'Sign in with passkeys',
  goal: 'Passkeys across the API and the web app',
  milestones: [
    {
      id: 'm1',
      title: 'Passkeys end to end',
      criteria: ['A passkey signs you in on the web'],
      tasks: [
        { id: 'server', title: 'WebAuthn endpoints', ...(projects.api ? { project: projects.api } : {}) },
        { id: 'client', title: 'Passkey button', ...(projects.web ? { project: projects.web } : {}) },
      ],
    },
  ],
});

