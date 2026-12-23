import { describe, expect, it } from 'vitest';
import type { RuntimeChoice, RuntimeModel } from '../src/shared/agent-runtimes.js';
import { choicesThere, fitThere, pickOfChoice } from '../packages/mac/src/machines/moved-agent.js';

const model = (value: string): RuntimeModel => ({ value, label: value, description: '' });
const there = {
  runtimes: [
    { id: 'claude', label: 'Claude', available: true },
    { id: 'codex', label: 'Codex', available: false },
    { id: 'local', label: 'Local model', available: true, models: [model('mine')] },
  ] as RuntimeChoice[],
  models: [model('opus')],
};

describe('the agent a chat goes on with on another computer', () => {
  it('is never another one by itself: a local model or an agent that isn’t there must be picked again', () => {
    expect(fitThere({ runtime: 'local', label: 'Local model', model: 'qwen' }, there, 'claude')).toEqual({ missing: 'qwen' });
    expect(fitThere({ runtime: 'codex', label: 'Codex' }, there, 'claude')).toEqual({ missing: 'Codex' });
  });

  it('is picked from what that computer runs now, its own default first', () => {
    const { options, first } = choicesThere(there, { runtime: 'claude', label: 'Claude', model: 'opus' });
    expect(options.map((o) => o.value)).toEqual(['claude:', 'claude:opus', 'local:mine']);
    expect(first).toBe('claude:opus');
    // Its default can't run now: the first one that can.
    expect(choicesThere(there, { runtime: 'codex', label: 'Codex' }).first).toBe('claude:');
    expect(choicesThere({ runtimes: there.runtimes.map((r) => ({ ...r, available: false })), models: [] }, { runtime: 'claude', label: 'Claude' })).toEqual({ options: [] });
    expect(pickOfChoice('local:mine', there, 'claude')).toEqual({ agent: { runtime: 'local', label: 'Local model', model: 'mine' } });
    expect(pickOfChoice('claude:opus', there, 'claude')).toEqual({ model: 'opus' });
  });
});
