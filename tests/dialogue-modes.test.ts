import { describe, expect, it } from 'vitest';
import { WORK_OUTSIDE_REASON } from '../src/agent/dialogue-tools.js';
import type { DialogueTurnRun } from '../src/core/dialogues/chair.js';
import { Dialogues } from '../src/core/dialogues/service.js';
import { Store, initialState } from '../src/core/store.js';
import type { AgentRef } from '../src/protocol.js';

const CLAUDE: AgentRef = { runtime: 'claude', label: 'Claude' };
const CODEX: AgentRef = { runtime: 'codex', label: 'Codex' };

function setup(answers: Record<number, string> = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'me', isHost: true, home: '/h' });
  const runs: DialogueTurnRun[] = [];
  const toasts: string[] = [];
  const d = new Dialogues({
    store,
    selfId: () => 'me',
    selfName: () => 'Kayra',
    myAgents: () => [CLAUDE, CODEX],
    toast: (t) => toasts.push(t),
    worktreeOf: (channel) => (channel === 'ws:wt1' ? '/projects/app/.wt/fix-login' : undefined),
    runTurn: async (run) => {
      runs.push(run);
      return { text: answers[run.turn] ?? `turn ${run.turn}`, tokens: 10 };
    },
  });
  return { store, d, runs, toasts };
}

describe('work', () => {
  it('runs in exactly one worktree: its conversation’s, with the commit rules’ env', async () => {
    const { store, d, runs, toasts } = setup();
    // Not in a worktree: refused, said.
    d.fromComposer('/dialogue claude codex work on the flaky login test, 2 turns', 'room');
    expect(toasts.at(-1)).toMatch(/one worktree/);
    expect(Object.keys(store.getState().dialogues)).toHaveLength(0);

    d.fromComposer('/dialogue claude codex work on the flaky login test, 2 turns', 'ws:wt1');
    const id = Object.keys(store.getState().dialogues)[0]!;
    expect(store.getState().dialogues[id]).toMatchObject({ mode: 'work', worktree: '/projects/app/.wt/fix-login' });
    d.confirm(id);
    await d.chair.settled(id);
    expect(runs).toHaveLength(2);
    for (const r of runs) {
      expect(r.input.scope).toBe('folder');
      expect(r.input.env).toMatchObject({ BELUGA_WORKTREE: '/projects/app/.wt/fix-login', KLAUD_WORKTREE: '/projects/app/.wt/fix-login' });
      expect(r.input.vetTool?.('Edit', { file_path: '/projects/app/.wt/fix-login/src/login.ts' })).toBeUndefined();
      expect(r.input.vetTool?.('Write', { file_path: 'src/new.ts' })).toBeUndefined();
      expect(r.input.vetTool?.('Write', { file_path: '/projects/app/src/login.ts' })).toBe(WORK_OUTSIDE_REASON);
      expect(r.input.vetTool?.('Edit', { file_path: '/projects/app/.wt/fix-login/../other/x.ts' })).toBe(WORK_OUTSIDE_REASON);
      expect(r.input.vetTool?.('Bash', { command: 'npm test' })).toBeUndefined();
    }
  });
});
