import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { popupNeeds, popupRequests } from '../packages/mac/src/gateway/popup-model.js';

/** BLG-9: the request pop-up also says when your own Claude, or a plan, needs you. */

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'worktree', extra: Partial<Workspace> = {}): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind, projectRoot: '/tmp/p', branch: `klaud/${name}`, createdAt: 0, external: false, ...extra }) as unknown as Workspace;

function setup() {
  const store = new Store(initialState('room'));
  const project: Project = { id: 'api', name: 'bob-api', root: '/tmp/bob-api', base: 'main', workspaces: [ws('w9', 'api', 'add-auth')] };
  store.dispatch({ type: 'projects', projects: [project] });
  let n = 0;
  const add = (w: Workspace): void => store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  const controller = {
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string) => {
      const w = ws(`w${++n}`, projectId, name);
      add(w);
      return w;
    },
    newChat: async (projectId: string, title: string) => {
      const w = ws(`c${++n}`, projectId, title, 'chat', { askOnly: true } as Partial<Workspace>);
      add(w);
      return w;
    },
    renameChat: async () => undefined,
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null });
  const work = new PlansWork({ store, plans, board: boardWork, controller, askClaude: () => undefined, intend: () => undefined, delayMs: 0, git: null });
  return { store, board, plans, work, me: boardWork.me() };
}

describe('what your Claude needs, on the pop-up', () => {
  it('a friend’s request stays theirs (Allow / Decline on its own card), never shown twice', () => {
    const t = setup();
    const approval = { id: 'ap1', kind: 'request' as const, title: 'mia wants', detail: '', peer: 'mia-peer-0001', task: 't_abcdefghijk' };
    t.store.dispatch({ type: 'approval_add', approval });
    const tasks = [{ id: 't_abcdefghijk', direction: 'received', peerId: 'mia-peer-0001', peerName: 'mia', kind: 'ask', ask: 'hi', needs: [], by: 'agent', state: 'awaiting_approval', steps: [], createdAt: 1, updatedAt: 1 }] as never;
    const st = { ...t.store.getState(), gateway: { ...t.store.getState().gateway, tasks } };
    expect(popupRequests(st.approvals, tasks, false)).toHaveLength(1);
    expect(popupNeeds(st, { quiet: false })).toEqual([]);
  });
});
