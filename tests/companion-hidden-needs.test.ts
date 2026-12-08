import { describe, expect, it } from 'vitest';
import { type HiddenNeeds, isNeedHidden } from '../packages/companion/lib/link/needs.js';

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
