import { describe, expect, it } from 'vitest';
import { type HiddenNeeds, isNeedHidden, needAt } from '../packages/companion/lib/link/needs.js';

/**
 * The phone hides a needs-you item as soon as you answer it. An agent's questions of one prompt
 * share one id (src/companion/needs-you.ts), so hiding by id alone kept every later question of
 * the batch off the phone until the app restarted (BLG-1191).
 */
describe('hidden needs on the phone', () => {
  const q1 = { id: 'question:abc', title: 'Which database?' };
  const q2 = { id: 'question:abc', title: 'Which region?' };

  it('hides the question you answered', () => {
    const hidden: HiddenNeeds = new Map([[q1.id, q1.title]]);
    expect(isNeedHidden(hidden, q1)).toBe(true);
  });

  it('shows the next question of the same prompt at once', () => {
    const hidden: HiddenNeeds = new Map([[q1.id, q1.title]]);
    expect(isNeedHidden(hidden, q2)).toBe(false);
  });

  it('keeps a dismissed item hidden whatever it says', () => {
    const hidden: HiddenNeeds = new Map([[q1.id, null]]);
    expect(isNeedHidden(hidden, q1)).toBe(true);
    expect(isNeedHidden(hidden, q2)).toBe(true);
  });

  it('shows items it never hid', () => {
    expect(isNeedHidden(new Map(), q1)).toBe(false);
    expect(isNeedHidden(new Map([['approval:1', null]]), q1)).toBe(false);
  });
});

describe('going back in a group of questions on the phone', () => {
  const step = (title: string) => ({ title, actions: [] });
  const now = { id: 'question:abc', kind: 'question', topic: 'conv:room' as const, detail: 'The next ones', multi: true, ...step('Which region?'), group: { of: 3, steps: [{ ...step('Which database?'), picked: ['Redis'] }, step('Which region?')] } };

  it('shows the question you went back to, with nothing of the one you came from', () => {
    expect(needAt(now, 0)).toEqual({ id: 'question:abc', kind: 'question', topic: 'conv:room', title: 'Which database?', actions: [], picked: ['Redis'], group: now.group, at: 0 });
  });

  it('is where the Mac says when you went nowhere, or the group moved on', () => {
    expect(needAt(now, undefined)).toMatchObject({ title: 'Which region?', at: 1 });
    expect(needAt(now, 9)).toMatchObject({ title: 'Which region?', at: 1 });
    expect(needAt({ ...now, group: undefined }, 0)).toEqual({ ...now, group: undefined });
  });
});
