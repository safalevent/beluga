import { describe, expect, it } from 'vitest';
import { once, presetTrigger } from '../packages/mac/src/chat/schedule-model.js';
import { NO_TIME, type TimeDetect, escape, heldTime, offerTime, pickPreset, scheduleWhen, typed } from '../packages/mac/src/chat/schedule-detect.js';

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

  it('is never read in the middle of the message', () => {
    const { detect, text } = type('check the build in 10 minutes and tomorrow ');
    expect(detect.held).toBeUndefined();
    expect(scheduleWhen(detect, text, 'tomorrow', NOW).trigger).toEqual(presetTrigger('tomorrow', NOW));
  });

  it('stays the When while you write the message after it', () => {
    const { detect, text } = type('in 10 minutes check the build tomorrow ');
    expect(detect.held).toBe('in 10 minutes');
    expect(scheduleWhen(detect, text, 'tomorrow', NOW).message).toBe('check the build tomorrow ');
  });

  it('grows when the next words say more of the same time', () => {
    expect(type('tomorrow ').detect.held).toBe('tomorrow');
    expect(type('tomorrow at 5pm ').detect.held).toBe('tomorrow at 5pm');
    expect(type('at 10 ').detect.held).toBe('at 10');
    expect(type('in 2 hours and 30 minutes check ').detect.held).toBe('in 2 hours and 30 minutes');
  });

  it('goes when you change its words', () => {
    const { detect, text } = type('in 10 minutes ');
    const edited = 'in 1 minutes ';
    expect(typed(detect, { before: text, text: edited, caret: 4, scheduling: true, now: NOW }).held).toBeUndefined();
  });
});

describe('esc', () => {
  it('gives the words back: the When is the preset again, and the box stays a schedule', () => {
    const { detect, text } = type('in 10 minutes check');
    const out = escape(detect);
    expect(out.leave).toBe(false);
    expect(out.detect.held).toBeUndefined();
    expect(scheduleWhen(out.detect, text, 'in-1h', NOW)).toMatchObject({ trigger: presetTrigger('in-1h', NOW), message: 'in 10 minutes check' });
  });

  it('leaves the schedule when no time is the When', () => {
    expect(escape(NO_TIME).leave).toBe(true);
    const { detect } = type('in 10 minutes ');
    expect(escape(escape(detect).detect).leave).toBe(true);
  });

  it('keeps them words while you go on typing', () => {
    const { detect, text } = type('in 10 minutes ');
    expect(type('check the build ', { detect: escape(detect).detect, text }).detect.held).toBeUndefined();
    const day = type('tomorrow ');
    expect(type('at 5pm ', { detect: escape(day.detect).detect, text: day.text }).detect.held).toBeUndefined();
  });

  it('then a Space right after the same words reads them again', () => {
    const { detect, text } = type('in 10 minutes ');
    const undone = escape(detect).detect;
    // Backspace the Space, then type it again.
    const back = typed(undone, { before: text, text: 'in 10 minutes', caret: 13, scheduling: true, now: NOW });
    expect(back.held).toBeUndefined();
    expect(type(' ', { detect: back, text: 'in 10 minutes' }).detect.held).toBe('in 10 minutes');
  });

  it('a Space typed right after the words, with the message already after them, reads them again', () => {
    const undone = escape(type('in 10 minutes ').detect).detect;
    const before = 'in 10 minutes check';
    const text = 'in 10 minutes  check';
    expect(typed(undone, { before, text, caret: 14, scheduling: true, now: NOW }).held).toBe('in 10 minutes');
  });
});

describe('a preset picked', () => {
  it('wins over the time words: they are words again until a Space right after them', () => {
    const { detect, text } = type('in 10 minutes check');
    const picked = pickPreset(detect);
    expect(scheduleWhen(picked, text, 'in-1h', NOW).trigger).toEqual(presetTrigger('in-1h', NOW));
    expect(type(' the build ', { detect: picked, text }).detect.held).toBeUndefined();
  });
});

describe('an ordinary message that starts with a time (BLG-1376)', () => {
  it('offers that time, with the message after it', () => {
    expect(offerTime('in 10 minutes can we do this', NOW)).toMatchObject({ phrase: 'in 10 minutes', at: TEN_MINUTES, message: 'can we do this' });
  });

  it('offers nothing for the time alone, a time in the middle, or one you said no to', () => {
    expect(offerTime('in 10 minutes', NOW)).toBeUndefined();
    expect(offerTime('check the build in 10 minutes', NOW)).toBeUndefined();
    expect(offerTime("tomorrow's notes are up", NOW)).toBeUndefined();
    expect(offerTime('in 10 minutes can we do this', NOW, 'in 10 minutes')).toBeUndefined();
  });

  it('taken, holds the same words as the When', () => {
    const text = 'in 10 minutes can we do this';
    const said = offerTime(text, NOW)!;
    expect(scheduleWhen({ held: said.phrase }, text, 'tomorrow', NOW)).toMatchObject({ trigger: once(TEN_MINUTES), message: 'can we do this' });
  });
});
