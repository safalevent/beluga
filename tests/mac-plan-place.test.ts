import { describe, expect, it } from 'vitest';
import { readPlaces } from '../packages/mac/src/plans/plan-place.js';

describe('how a plan was last seen in the chats (its page or its whole conversation)', () => {
  it('reads what was saved, the old list of plan ids too', () => {
    expect(readPlaces(['p1', 3, null, 'p2'])).toEqual([
      { id: 'p1', place: 'chat' },
      { id: 'p2', place: 'chat' },
    ]);
    expect(readPlaces([{ id: 'p1', place: 'plan', panel: true }, { id: 'p2', place: 'x' }, { place: 'chat' }])).toEqual([{ id: 'p1', place: 'plan', panel: true }]);
    expect(readPlaces({})).toEqual([]);
  });
});
