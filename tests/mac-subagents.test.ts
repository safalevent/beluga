import { describe, expect, it } from 'vitest';
import type { CcAgent, CcSession } from '../src/core/claude-code/model.js';
import { agentResidue } from '../packages/mac/src/claude-code/subagents-model.js';

const agent = (id: string, extra: Partial<CcAgent> = {}): CcAgent => ({ id, description: `Task ${id}`, type: 'general-purpose', background: true, status: 'finished', startedAt: 1, lastAt: 2, steps: 3, ...extra });
const session = (id: string, agents: CcAgent[], extra: Partial<CcSession> = {}): CcSession => ({ id, title: id, cwd: '/r', status: 'idle', lastAt: 1, steps: 1, agents, ...extra });
const WT = '/r/.claude/worktrees/agent-a09dac5d30f83f08a';

describe('sub-agents in the Mac app', () => {
  const live = agent('live1', { status: 'running', lastAt: 10, toolUseId: 'toolu_1' });
  const isolated = agent('a09dac5d30f83f08a', { worktree: { path: WT, branch: 'worktree-agent-a09dac5d30f83f08a' } });
  const nested = agent('kid', { parentAgentId: 'live1' });
  const mine = session('s1', [isolated, live, nested], { own: true, workspaceId: 'ws1' });

  it('says plainly what a sub-agent left, and only clears what has nothing to lose', () => {
    const wt = { path: WT, branch: 'worktree-agent-x' };
    const done = { agent: agent('d', { worktree: wt }), session: mine };
    expect(agentResidue(done, { status: { changed: 1, ahead: 2, behind: 0 } })).toMatchObject({ kind: 'some', short: '2 commits · 1 file', clearable: false });
    expect(agentResidue(done, { status: { changed: 0, ahead: 0, behind: 3 } })).toMatchObject({ kind: 'none', short: 'Nothing left', clearable: true });
    expect(agentResidue(done, {})).toMatchObject({ kind: 'unknown', clearable: false });
    // Its worktree is gone already.
    expect(agentResidue(done)).toMatchObject({ kind: 'none', clearable: true });
    // No worktree of its own: it worked in its parent's folder.
    expect(agentResidue({ agent: agent('s'), session: mine })).toMatchObject({ kind: 'shared', clearable: true });
    // Still working: never cleared.
    expect(agentResidue({ agent: agent('r', { status: 'running' }), session: mine }).clearable).toBe(false);
    expect(agentResidue({ agent: agent('r', { status: 'running', worktree: wt }), session: mine }, { status: { changed: 0, ahead: 0, behind: 0 } }).clearable).toBe(false);
  });
});
