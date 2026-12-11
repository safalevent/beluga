import { describe, expect, it, vi } from 'vitest';
import { otherGitTrouble, troubleLine } from '../src/shared/git-trouble.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { Workbench, fixGitStepPrompt } from '../src/core/workbench.js';

/**
 * BLG-1222: Create PR failed because the project's own pre-push hook stopped it, and Beluga showed
 * only a red toast with git's line. Any error Beluga has no card for now gets one, whose main
 * action hands it to the worktree's agent to fix and try again.
 */

const HOOK_BLOCKED = [
  'Push blocked: the private-string guard cannot run: its ratel-platform clone is gone (/code/ee/src/.git).',
  'error: failed to push some refs to \'github.com:me/app.git\'',
].join('\n');

describe('otherGitTrouble', () => {
  it('a hook that stopped the push: says so, quotes the reason, and offers the agent first', () => {
    const t = otherGitTrouble(HOOK_BLOCKED, 'GitHub didn’t open the pull request', 'Claude')!;
    expect(t.kind).toBe('other');
    expect(t.title).toBe('GitHub didn’t open the pull request');
    expect(t.explain).toContain('a git hook');
    expect(t.explain).toContain('Push blocked: the private-string guard cannot run');
    expect(t.fixes.map((f) => f.id)).toEqual(['ask_claude', 'retry']);
    expect(t.fixes[0]?.label).toBe('Ask Claude to Fix It');
    expect(t.raw).toBe(HOOK_BLOCKED);
    expect(troubleLine(t)).toBe('GitHub didn’t open the pull request. See how to fix it in Beluga on your Mac.');
  });

  it('any other error: quotes its first line without git’s prefix, in the agent’s name', () => {
    const t = otherGitTrouble('\nfatal: refusing to merge unrelated histories\nmore', 'Couldn’t merge into origin/main', 'Codex')!;
    expect(t.explain).toBe('It said: “refusing to merge unrelated histories”. Codex can find out what went wrong, fix it and try again.');
    expect(t.fixes[0]?.label).toBe('Ask Codex to Fix It');
  });

  it('a long reason is cut in the sentence and kept whole in Details', () => {
    const long = `x${'y'.repeat(400)}`;
    const t = otherGitTrouble(long, 'It failed', 'Claude')!;
    expect(t.explain.length).toBeLessThan(long.length);
    expect(t.raw).toBe(long);
  });

  it('no words to go on: no card', () => {
    expect(otherGitTrouble('  \n ', 'It failed', 'Claude')).toBeUndefined();
  });
});

describe('fixGitStepPrompt', () => {
  it('gives the agent the error, forbids skipping the hook, and says what to do again', () => {
    const p = fixGitStepPrompt('GitHub didn’t open the pull request', `\x1b[31m${HOOK_BLOCKED}\x1b[0m`, 'pr_draft');
    expect(p).toContain('Push blocked: the private-string guard cannot run');
    expect(p).not.toContain('\x1b[');
    expect(p).toContain('--no-verify');
    expect(p).toContain('ask me first');
    expect(p).toContain('gh pr create --draft');
  });
});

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

  it('keeps the toast with the reason, and returns a card to fix it', async () => {
    const { wb, toasts } = make();
    const out = await wb.quickPr('auth');
    expect(out.ok).toBe(false);
    expect(out.message).toBe('GitHub didn’t open the pull request: Push blocked: the private-string guard cannot run: its ratel-platform clone is gone (/code/ee/src/.git).');
    expect(toasts.at(-1)).toBe(out.message);
    expect(out.trouble?.kind).toBe('other');
    expect(out.trouble?.fixes[0]?.id).toBe('ask_claude');
  });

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

  it('with no error seen yet, there is nothing to hand over', async () => {
    const { wb, asked } = make();
    expect((await wb.gitFix('auth', 'ask_claude', 'pr')).ok).toBe(false);
    expect(asked).toHaveLength(0);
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

  it('tells the agent to merge, never rebase or force-push, and to push again', () => {
    const p = fixGitStepPrompt('Couldn’t push beluga/x', AHEAD, 'none');
    expect(p).toContain('git fetch origin');
    expect(p).toContain('never force-push');
    expect(p).toContain('git push origin HEAD');
    expect(p).not.toContain('press the button again');
    expect(fixGitStepPrompt('GitHub didn’t open the pull request', AHEAD, 'pr')).toContain('gh pr create');
  });
});

describe('the quoted reason', () => {
  it('drops its own full stop, so the sentence has one', () => {
    expect(otherGitTrouble('Push blocked: the clone is gone (/a/.git).', 'It failed', 'Claude')!.explain).toContain('(/a/.git)”. Claude');
  });
});
