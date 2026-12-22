import { describe, expect, it } from 'vitest';
import { agentLabel, agentName } from '../src/shared/agent-label.js';

describe('agentLabel (BLG-435)', () => {
  it('an older Mac’s agent (no ref) is Claude', () => {
    expect(agentLabel(undefined, 'bob', false)).toBe("bob's Claude");
    expect(agentName(undefined)).toBe('Claude');
  });
});

