import { describe, expect, it } from 'vitest';
import { placeOf, readPlaces, withPlace } from '../packages/mac/src/plans/plan-place.js';

describe('how a plan was last seen in the chats (its page or its whole conversation)', () => {
  it('opens on the page by default, in the conversation once seen there, and back', () => {
    expect(placeOf([], 'p1')).toBe('plan');
    const left = withPlace([], 'p1', 'chat');
    expect(placeOf(left, 'p1')).toBe('chat');
    expect(placeOf(withPlace(left, 'p1', 'plan'), 'p1')).toBe('plan');
    expect(withPlace(left, 'p1', 'chat')).toBe(left);
  });

  it('reads what was saved, the old list of plan ids too', () => {
    expect(readPlaces(['p1', 3, null, 'p2'])).toEqual([
      { id: 'p1', place: 'chat' },
      { id: 'p2', place: 'chat' },
    ]);
    expect(readPlaces([{ id: 'p1', place: 'plan', panel: true }, { id: 'p2', place: 'x' }, { place: 'chat' }])).toEqual([{ id: 'p1', place: 'plan', panel: true }]);
    expect(readPlaces({})).toEqual([]);
  });
});
