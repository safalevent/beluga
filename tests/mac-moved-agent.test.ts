import { describe, expect, it } from 'vitest';
import type { RuntimeChoice, RuntimeModel } from '../src/shared/agent-runtimes.js';
import { fitThere } from '../packages/mac/src/machines/moved-agent.js';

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
});
