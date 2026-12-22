import { describe, expect, it, vi } from 'vitest';
import { otherGitTrouble } from '../src/shared/git-trouble.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { Workbench } from '../src/core/workbench.js';

/**
 * BLG-1222: Create PR failed because the project's own pre-push hook stopped it, and Beluga showed
 * only a red toast with git's line. Any error Beluga has no card for now gets one, whose main
 * action hands it to the worktree's agent to fix and try again.
 */

const HOOK_BLOCKED = [
  'Push blocked: the private-string guard cannot run: its ratel-platform clone is gone (/code/ee/src/.git).',
  'error: failed to push some refs to \'github.com:me/app.git\'',
].join('\n');

describe('Create PR stopped by a hook (Workbench)', () => {
  const make = () => {
    const store = new Store(initialState('t', 'ask'));
    const ws = { id: 'auth', name: 'auth', kind: 'worktree', branch: 'beluga/add-auth', base: 'origin/main', path: '/code/auth', projectId: 'p1', status: { changed: 0, ahead: 1, behind: 0 } };
    const manager = { list: [{ id: 'p1', workspaces: [ws] }], find: (id: string) => (id === ws.id ? ws : undefined), commitAll: vi.fn() };
    const toasts: string[] = [];
    const asked: Array<[string, string]> = [];
    const open = vi.fn();
    const wb = new Workbench({
      store,
      controller: { manager, refresh: async () => undefined, open } as unknown as WorkspaceController,
      notify: () => undefined,
      toast: (t) => void toasts.push(t),
      intend: () => undefined,
      askClaude: (prompt, channel) => void asked.push([prompt, channel]),
      setPrefs: () => undefined,
      remoteRef: () => undefined,
      gitSetup: async () => ({ gh: 'ok', remote: 'git@github.com:me/app.git' }),
      createPr: async () => {
        throw Object.assign(new Error(HOOK_BLOCKED.split('\n')[0]), { raw: HOOK_BLOCKED });
      },
    });
    store.dispatch({ type: 'gh', ok: true });
    return { wb, toasts, asked, open };
  };

  it('Ask Claude to Fix It hands the error to the worktree’s agent and opens it', async () => {
    const { wb, asked, open } = make();
    await wb.quickPr('auth');
    const out = await wb.gitFix('auth', 'ask_claude', 'pr');
    expect(out.ok).toBe(true);
    expect(open).toHaveBeenCalledWith('auth');
    expect(asked).toHaveLength(1);
    expect(asked[0]![1]).toBe('ws:auth');
    expect(asked[0]![0]).toContain('private-string guard');
    expect(asked[0]![0]).toContain('gh pr create');
  });
});

describe('a push GitHub refuses because it has newer commits (BLG-1243)', () => {
  const AHEAD = 'GitHub has commits on beluga/release-to-homebrew that this worktree doesn’t: bring them in first (git pull), or check who pushed there';
  const GIT_SAID = ' ! [rejected]        beluga/x -> beluga/x (fetch first)\nerror: failed to push some refs\nhint: Updates were rejected because the remote contains work that you do not';

  it('names the case and offers the agent to bring the commits in', () => {
    for (const raw of [AHEAD, GIT_SAID]) {
      const t = otherGitTrouble(raw, 'Couldn’t push beluga/x', 'Claude')!;
      expect(t.title).toBe('GitHub has newer commits on this branch');
      expect(t.fixes.map((f) => f.id)).toEqual(['ask_claude', 'retry']);
      expect(t.fixes[0]?.label).toBe('Bring Them In with Claude');
    }
  });
});

