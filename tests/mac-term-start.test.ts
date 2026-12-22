import { beforeEach, describe, expect, it } from 'vitest';
import { askStart, closeStart, forgetStart, holdsStart, resetStarts } from '../packages/mac/src/lib/term-start.js';

/** A shell starts when you ask for one, not each time a chat or project opens. */
describe('starting a terminal’s shell', () => {
  beforeEach(resetStarts);
  const SHELL = 'shell:ws1';
  const OTHER = 'shell:ws2';

  it('starts the one you asked for, and only that one, until you close it', () => {
    askStart(SHELL);
    expect(holdsStart(SHELL, {}, false)).toBe(false);
    expect(holdsStart(OTHER, {}, false)).toBe(true);
    forgetStart(SHELL);
    expect(holdsStart(SHELL, {}, false)).toBe(true);
  });

  it('a shell you closed stays closed, even where shells start by themselves, until you start it', () => {
    askStart(SHELL);
    closeStart(SHELL);
    expect(holdsStart(SHELL, {}, false)).toBe(true);
    expect(holdsStart(SHELL, {}, true)).toBe(true);
    // Still running for a moment (the close is on its way): shown until it's gone.
    expect(holdsStart(SHELL, { [SHELL]: {} }, true)).toBe(false);
    expect(holdsStart(OTHER, {}, true)).toBe(false);
    askStart(SHELL);
    expect(holdsStart(SHELL, {}, true)).toBe(false);
    expect(holdsStart(SHELL, {}, false)).toBe(false);
  });
});
