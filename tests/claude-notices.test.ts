import { describe, expect, it } from 'vitest';
import { isLimitNotice } from '../src/shared/claude-notices.js';

describe('isLimitNotice', () => {
  it("knows Claude Code's limit notices, not answers that talk about limits", () => {
    for (const t of ["You've hit your limit · resets 3pm (Europe/Istanbul)", 'You’ve hit your session limit · resets 9pm', 'Claude AI usage limit reached|1760000000', '5-hour limit reached ∙ resets 9pm', 'Done so far.\n\nWeekly limit reached ∙ resets Oct 24']) expect(isLimitNotice(t)).toBe(true);
    for (const t of ['', 'The rate limiter allows 60 requests a minute.', 'Fixed it: the session limit reached its max because of a bug, now it resets correctly and everything is fine and tested and documented in the README which explains the whole thing at great length, far longer than any notice Claude Code would print at all ever.']) expect(isLimitNotice(t)).toBe(false);
  });
});
