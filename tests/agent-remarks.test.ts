import { describe, expect, it } from 'vitest';
import { type Action, type LogItem, initialState, reduceDomain } from '../src/core/store.js';

/** What Claude says between its steps is kept apart from its answer (the words after its last step). */

type AgentItem = Extract<LogItem, { type: 'agent' }>;

const ev = (event: string, text: string, ts: number): Action => ({ type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'me', event, text, ts, channel: 'ws:w1' }) as Action;
const card = (actions: readonly Action[]): AgentItem => actions.reduce(reduceDomain, initialState('room')).log.find((l): l is AgentItem => l.type === 'agent')!;

describe('agent remarks', () => {
  it('moves words to remarks once a step follows them, and keeps only the words after the last step as the answer', () => {
    const c = card([ev('started', '', 1), ev('text', 'Let me look.', 2), ev('tool', 'Read a.ts', 3), ev('text', 'Found it.', 4), ev('text', 'Now the tests.', 5), ev('tool', 'Bash npm test', 6), ev('text', 'All green.', 7)]);
    expect(c.remarks).toEqual([
      { text: 'Let me look.', ts: 2 },
      { text: 'Found it.\n\nNow the tests.', ts: 4 },
    ]);
    expect(c.text).toBe('All green.');
  });

  it('the answer the run ends with replaces the words since its last step, remarks stay', () => {
    const c = card([ev('started', '', 1), ev('text', 'Checking.', 2), ev('tool', 'Read a.ts', 3), ev('text', 'It works.', 4), ev('done', 'It works.', 5)]);
    expect(c.text).toBe('It works.');
    expect(c.remarks).toEqual([{ text: 'Checking.', ts: 2 }]);
  });
});
