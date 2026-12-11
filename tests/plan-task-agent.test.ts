import { describe, expect, it } from 'vitest';
import type { AgentRef } from '../src/protocol.js';
import { planAgentsQuiet, taskAgentSeen, taskAgentWords } from '../src/core/plans/task-agent.js';

/** The agent and model a plan's task card names (src/core/plans/task-agent.ts), on the plan's roles. */

const HAIKU: AgentRef = { runtime: 'claude', label: 'Claude', model: 'haiku' };
const CLAUDE: AgentRef = { runtime: 'claude', label: 'Claude' };
const CODEX: AgentRef = { runtime: 'codex', label: 'Codex' };
const OPUS: AgentRef = { runtime: 'claude', label: 'Claude', model: 'opus' };

// As the store keeps a workspace: its agent without the model, the model beside it.
const st = (opts: { worktree?: AgentRef; projectAgent?: AgentRef } = {}) => ({
  projects: [
    {
      id: 'api',
      name: 'bob-api',
      workspaces: [{ id: 'w1', ...(opts.worktree ? { agent: { runtime: opts.worktree.runtime, label: opts.worktree.label }, ...(opts.worktree.model ? { model: opts.worktree.model } : {}) } : {}) }],
    },
  ],
  prefs: opts.projectAgent ? { projectAgents: { 'bob-api': opts.projectAgent } } : {},
});
const plan = (agent?: AgentRef) => (agent ? { agent } : {});
const task = { task: { project: 'api' } };

describe('a task card’s model', () => {
  it('at work: its worktree’s agent and model, whatever the plan says', () => {
    expect(taskAgentSeen(plan(CODEX), { worktree: 'w1' }, st({ worktree: HAIKU }))).toEqual({ agent: HAIKU, ran: true });
    // On your default agent there: nothing to name.
    expect(taskAgentSeen(plan(CODEX), { worktree: 'w1' }, st())).toEqual({ ran: true });
  });

  it('not yet: the task’s own agent, else the plan’s builder, else the project’s agent, else nothing', () => {
    expect(taskAgentSeen(plan(CODEX), { issue: { agent: OPUS } }, st({ projectAgent: CLAUDE }))).toEqual({ agent: OPUS, ran: false });
    expect(taskAgentSeen(plan(CODEX), task, st({ projectAgent: CLAUDE }))).toEqual({ agent: CODEX, ran: false });
    expect(taskAgentSeen(plan(), task, st({ projectAgent: HAIKU }))).toEqual({ agent: HAIKU, ran: false });
    expect(taskAgentSeen(plan(), task, st())).toEqual({ ran: false });
  });

  it('a task that’s yours to do names no agent', () => {
    expect(taskAgentSeen(plan(CODEX), { forYou: true }, st())).toEqual({ ran: false });
  });

  it('without the plan (the canvas), only one at work shows', () => {
    expect(taskAgentSeen(undefined, {}, st({ projectAgent: HAIKU }))).toEqual({ ran: false });
    expect(taskAgentSeen(undefined, { worktree: 'w1' }, st({ worktree: HAIKU }))).toEqual({ agent: HAIKU, ran: true });
  });

  it('is named as upstream names a plan’s agents: the agent, with its model when one is known', () => {
    expect(taskAgentWords(HAIKU)).toBe('Claude (Haiku)');
    expect(taskAgentWords(CODEX)).toBe('Codex');
  });

  it('names no agent when every task is on the planning chat’s agent', () => {
    // The planning chat (w1) is on Haiku; the plan's builder is Haiku too.
    const home = { ...plan(HAIKU), home: 'ws:w1' };
    expect(planAgentsQuiet(home, [{}, { worktree: 'w1' }, { forYou: true }], st({ worktree: HAIKU }))).toBe(true);
    // One task on another agent: they all say theirs.
    expect(planAgentsQuiet(home, [{}, { issue: { agent: CODEX } }], st({ worktree: HAIKU }))).toBe(false);
    // Same agent, another model: that's a difference worth saying.
    expect(planAgentsQuiet(home, [{ issue: { agent: OPUS } }], st({ worktree: HAIKU }))).toBe(false);
    // All on your default agent, the planning chat too: nothing to say.
    expect(planAgentsQuiet({ ...plan(), home: 'ws:w1' }, [{}, { worktree: 'w1' }], st())).toBe(true);
    // A builder the planning chat isn't on: the cards say it.
    expect(planAgentsQuiet({ ...plan(CODEX), home: 'ws:w1' }, [{}], st({ worktree: HAIKU }))).toBe(false);
  });
});
