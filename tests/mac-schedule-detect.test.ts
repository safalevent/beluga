import { describe, expect, it } from 'vitest';
import { once } from '../packages/mac/src/chat/schedule-model.js';
import { NO_TIME, type TimeDetect, heldTime, scheduleWhen, typed } from '../packages/mac/src/chat/schedule-detect.js';

/** A time typed at the start of a schedule's message becomes its When on Space; esc gives the words back (BLG-1267). */

const NOW = new Date(2026, 10, 12, 14, 30, 15).getTime();
const TEN_MINUTES = new Date(2026, 10, 12, 14, 41).getTime();

/** Types `keys` one at a time at the end of `text`, as the box would, in a schedule (or not). */
function type(keys: string, from: { detect?: TimeDetect; text?: string; scheduling?: boolean } = {}): { detect: TimeDetect; text: string } {
  let detect = from.detect ?? NO_TIME;
  let text = from.text ?? '';
  for (const key of keys) {
    const before = text;
    text += key;
    detect = typed(detect, { before, text, caret: text.length, scheduling: from.scheduling ?? true, now: NOW });
  }
  return { detect, text };
}

describe('a time at the start of a schedule', () => {
  it('becomes the When when you type the Space after it', () => {
    const typing = type('in 10 minutes');
    expect(typing.detect.held).toBeUndefined();
    const { detect, text } = type(' ', typing);
    expect(detect.held).toBe('in 10 minutes');
    expect(heldTime(detect, text, NOW)?.span).toEqual({ start: 0, end: 13 });
    expect(scheduleWhen(detect, `${text}check the build`, 'tomorrow', NOW)).toMatchObject({ trigger: once(TEN_MINUTES), message: 'check the build' });
  });

  it('is never read in an ordinary message', () => {
    expect(type('in 10 minutes check the build', { scheduling: false }).detect).toEqual(NO_TIME);
  });

  it('goes when you change its words', () => {
    const { detect, text } = type('in 10 minutes ');
    const edited = 'in 1 minutes ';
    expect(typed(detect, { before: text, text: edited, caret: 4, scheduling: true, now: NOW }).held).toBeUndefined();
  });
});
