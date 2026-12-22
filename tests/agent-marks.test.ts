import { describe, expect, it } from 'vitest';
import { runtimeChoices } from '../src/shared/agent-runtimes.js';
import { agentForChoice, choiceForAgent } from '../src/ui/agent-choice.js';

describe('the agents you can pick', () => {
  const runtimes = runtimeChoices((id) => (id === 'claude' ? {} : id === 'codex' ? { models: [{ value: 'gpt-5.5', label: 'GPT-5.5', description: '' }] } : undefined));

  it('a value and its agent go both ways (an older bare model is Claude’s)', () => {
    expect(agentForChoice('codex:gpt-5.5', runtimes)).toEqual({ runtime: 'codex', label: 'Codex', model: 'gpt-5.5' });
    expect(agentForChoice('claude:', runtimes)).toEqual({ runtime: 'claude', label: 'Claude' });
    expect(agentForChoice('opus')).toEqual({ runtime: 'claude', label: 'Claude', model: 'opus' });
    expect(choiceForAgent({ runtime: 'codex', label: 'Codex', model: 'gpt-5.5' })).toBe('codex:gpt-5.5');
    expect(choiceForAgent(undefined)).toBe('claude:');
  });
});
