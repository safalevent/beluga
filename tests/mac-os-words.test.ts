import { describe, expect, it } from 'vitest';
import { PICKER_NEVER_SHOWN_MS, screenShareProblem } from '../packages/mac/src/lib/os-words.js';

/** A Windows friend's Share Screen did nothing: no picker, and no word why (BLG-1190). */
describe('what a failed screen share says', () => {
  it('stays quiet when you cancel the picker', () => {
    for (const p of ['mac', 'windows', 'linux'] as const) {
      expect(screenShareProblem('NotAllowedError', 5000, p)).toBeUndefined();
      expect(screenShareProblem('AbortError', 50, p)).toBeUndefined();
    }
  });

  it('says so when Windows or Linux refused before a picker could show', () => {
    expect(screenShareProblem('NotAllowedError', PICKER_NEVER_SHOWN_MS - 1, 'windows')).toBe('Windows didn’t open the screen picker, so nothing is shared.');
    expect(screenShareProblem('NotAllowedError', 10, 'linux')).toBe('Linux didn’t open the screen picker, so nothing is shared.');
    expect(screenShareProblem('NotAllowedError', 10, 'mac')).toBeUndefined();
  });
});
