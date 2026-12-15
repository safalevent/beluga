import { describe, expect, it } from 'vitest';
import { modelMark } from '../src/shared/agent-marks.js';
import { runtimeChoices } from '../src/shared/agent-runtimes.js';
import { agentChoiceLabel, agentChoices, agentForChoice, choiceForAgent } from '../src/ui/agent-choice.js';

describe('agent marks', () => {
  it("a model's maker, by its id", () => {
    expect(modelMark('opus', 'claude')).toBe('anthropic');
    expect(modelMark('gpt-5.5', 'codex')).toBe('openai');
    expect(modelMark('gpt-oss-20b', 'local')).toBe('openai');
    expect(modelMark('claude-sonnet-4-5', 'local')).toBe('anthropic');
    expect(modelMark('qwen3', 'local')).toBe('localModel');
    // OpenCode's models are provider/model: the provider says whose; its own free ones are OpenCode's.
    expect(modelMark('anthropic/claude-sonnet-4-5', 'opencode')).toBe('anthropic');
    expect(modelMark('openai/gpt-5.5', 'opencode')).toBe('openai');
    expect(modelMark('opencode/big-pickle', 'opencode')).toBe('opencode');
  });

  it('DeepSeek and Kimi by their marks, from their own provider, a router or a local runtime (BLG-945)', () => {
    expect(modelMark('deepseek/deepseek-chat', 'opencode')).toBe('deepseek');
    expect(modelMark('openrouter/deepseek/deepseek-r1:free', 'opencode')).toBe('deepseek');
    expect(modelMark('deepseek-r1:14b', 'local')).toBe('deepseek');
    expect(modelMark('moonshotai/kimi-k2-0905-preview', 'opencode')).toBe('kimi');
    expect(modelMark('moonshotai-cn/kimi-k2-turbo-preview', 'opencode')).toBe('kimi');
    expect(modelMark('kimi-for-coding/kimi-k2-thinking', 'opencode')).toBe('kimi');
    expect(modelMark('opencode/kimi-k2', 'opencode')).toBe('kimi');
    expect(modelMark('openrouter/moonshotai/kimi-k2', 'opencode')).toBe('kimi');
    // A router serving another maker's model: that maker's.
    expect(modelMark('openrouter/anthropic/claude-sonnet-4.5', 'opencode')).toBe('anthropic');
    expect(modelMark('openrouter/openai/gpt-5', 'opencode')).toBe('openai');
  });
});

describe('the agents you can pick', () => {
  const runtimes = runtimeChoices((id) => (id === 'claude' ? {} : id === 'codex' ? { models: [{ value: 'gpt-5.5', label: 'GPT-5.5', description: '' }] } : undefined));
  const claude = [
    { value: '', label: "Claude Code's choice", description: '' },
    { value: 'opus', label: 'Opus', description: '' },
  ];

  it('every runtime with its models; one not set up stays, greyed, saying why', () => {
    const options = agentChoices(runtimes, claude);
    // Antigravity is one of your ACP agents: not in the list until you add it.
    expect(options.map((o) => o.label)).toEqual(['Claude', 'Claude · Opus', 'Codex', 'Codex · GPT-5.5', 'OpenCode', 'Copilot', 'Local model']);
    for (const runtime of ['opencode', 'copilot', 'local']) expect(options.find((o) => o.runtime === runtime)).toMatchObject({ disabled: true, why: expect.any(String) });
    expect(options.find((o) => o.value === 'codex:gpt-5.5')).toMatchObject({ group: 'Codex', mark: 'codex', model: 'gpt-5.5' });
  });

  it('a value and its agent go both ways (an older bare model is Claude’s)', () => {
    expect(agentForChoice('codex:gpt-5.5', runtimes)).toEqual({ runtime: 'codex', label: 'Codex', model: 'gpt-5.5' });
    expect(agentForChoice('claude:', runtimes)).toEqual({ runtime: 'claude', label: 'Claude' });
    expect(agentForChoice('opus')).toEqual({ runtime: 'claude', label: 'Claude', model: 'opus' });
    expect(choiceForAgent({ runtime: 'codex', label: 'Codex', model: 'gpt-5.5' })).toBe('codex:gpt-5.5');
    expect(choiceForAgent(undefined)).toBe('claude:');
  });

  it('an agent named as its picker names it, model and all (a plan’s Agents menu, Plan Settings)', () => {
    expect(agentChoiceLabel({ runtime: 'claude', label: 'Claude', model: 'opus' }, runtimes, claude)).toBe('Claude · Opus');
    expect(agentChoiceLabel({ runtime: 'codex', label: 'Codex', model: 'gpt-5.5' }, runtimes, claude)).toBe('Codex · GPT-5.5');
    expect(agentChoiceLabel({ runtime: 'claude', label: 'Claude' }, runtimes, claude)).toBe('Claude');
    expect(agentChoiceLabel(undefined, runtimes, claude)).toBe('Claude');
    // A model the list no longer has: its id in words.
    expect(agentChoiceLabel({ runtime: 'claude', label: 'Claude', model: 'claude-haiku-5-5' }, runtimes, claude)).toBe('Claude · Haiku 5.5');
  });
});
