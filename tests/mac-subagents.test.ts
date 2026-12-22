import { describe, expect, it } from 'vitest';
import type { AgentOrigin, CcAgent, CcSession } from '../src/core/claude-code/model.js';
import { agentIdOfPath, agentResidue, agentOfToolUse, agentOfWorktree, isAgentWorktree, steerable, subAgentsUnder } from '../packages/mac/src/claude-code/subagents-model.js';

const agent = (id: string, extra: Partial<CcAgent> = {}): CcAgent => ({ id, description: `Task ${id}`, type: 'general-purpose', background: true, status: 'finished', startedAt: 1, lastAt: 2, steps: 3, ...extra });
const session = (id: string, agents: CcAgent[], extra: Partial<CcSession> = {}): CcSession => ({ id, title: id, cwd: '/r', status: 'idle', lastAt: 1, steps: 1, agents, ...extra });
const WT = '/r/.claude/worktrees/agent-a09dac5d30f83f08a';

describe('sub-agents in the Mac app', () => {
  const live = agent('live1', { status: 'running', lastAt: 10, toolUseId: 'toolu_1' });
  const isolated = agent('a09dac5d30f83f08a', { worktree: { path: WT, branch: 'worktree-agent-a09dac5d30f83f08a' } });
  const nested = agent('kid', { parentAgentId: 'live1' });
  const mine = session('s1', [isolated, live, nested], { own: true, workspaceId: 'ws1' });
  const outside = session('s2', [agent('x', { lastAt: 5 })], { workspaceId: 'ws1' });

  it('finds a worktree’s agent, by what Claude Code recorded or the folder’s name', () => {
    expect(agentIdOfPath(WT)).toBe('a09dac5d30f83f08a');
    expect(agentIdOfPath('/r/worktrees/agent-x')).toBeUndefined();
    expect(agentOfWorktree([mine], { path: WT })?.agent.id).toBe('a09dac5d30f83f08a');
    expect(agentOfWorktree([session('s', [agent('a09dac5d30f83f08a')])], { path: WT })?.agent.id).toBe('a09dac5d30f83f08a');
    expect(agentOfToolUse([mine], 'toolu_1')?.agent.id).toBe('live1');
    expect(isAgentWorktree({ kind: 'worktree', external: true, path: WT })).toBe(true);
    expect(isAgentWorktree({ kind: 'worktree', external: true, path: '/r/wt/feature' })).toBe(false);
  });

  it('nests a conversation’s own sub-agents under it, in start order (their helpers stay inside them)', () => {
    // All started at the same moment here: by id.
    expect(subAgentsUnder([mine, outside], 'ws1').map((s) => s.agent.id)).toEqual(['a09dac5d30f83f08a', 'live1', 'x']);
    expect(steerable({ agent: live, session: mine })).toBe(true);
    expect(steerable({ agent: agent('x'), session: outside })).toBe(false);
  });

  it('keeps finished ones under what started them, from Claude Code’s files (the live one wins)', () => {
    const origin = (agentId: string, extra: Partial<AgentOrigin> = {}): AgentOrigin => ({ path: `/r/.claude/worktrees/agent-${agentId}`, agentId, sessionId: 'old', sessionTitle: 'Split it up', lastAt: 1, workspaceId: 'ws1', finished: true, ...extra });
    const list = subAgentsUnder([mine], 'ws1', [origin('past1', { description: 'Composer package', lastAt: 3 }), origin('a09dac5d30f83f08a'), origin('gone', { workspaceId: undefined }), origin('other', { workspaceId: 'ws2' })]);
    // A past one started (as far as is known) when it last wrote: after the live ones started.
    expect(list.map((s) => s.agent.id)).toEqual(['a09dac5d30f83f08a', 'live1', 'past1']);
    const past = list.find((s) => s.agent.id === 'past1')!;
    expect(past.past).toBe(true);
    expect(past.agent).toMatchObject({ description: 'Composer package', status: 'finished', worktree: { path: '/r/.claude/worktrees/agent-past1' } });
    expect(past.session).toMatchObject({ id: 'old', title: 'Split it up', workspaceId: 'ws1' });
    // Live, it's the watched one (not a second row).
    expect(list.find((s) => s.agent.id === 'a09dac5d30f83f08a')?.past).toBeUndefined();
  });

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
