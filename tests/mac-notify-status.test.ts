import { describe, expect, it } from 'vitest';
import { TEST_WINDOW_MS, testTone } from '../packages/mac/src/lib/sounds/test-sound.js';

/**
 * Settings › Notifications in the Mac app: the status line at the top (what macOS and Beluga's
 * own switches let through, and the button that fixes it), what a test notification reports,
 * and the test's sound, which the window plays itself so you hear it whatever macOS does.
 */

describe('the test’s sound', () => {
  const coin = { kind: 'chip', id: 'coin' } as const;

  it('a test asked for elsewhere (the terminal app) is played when it arrives', () => {
    expect(testTone({ sound: true, tone: coin }, false, 100_000, Number.NEGATIVE_INFINITY)).toEqual(coin);
    expect(testTone({ sound: true, tone: coin }, false, 1_000 + TEST_WINDOW_MS, 1_000)).toEqual(coin);
    // An older daemon that only says "with sound": the default.
    expect(testTone({ sound: true }, false, 100_000, 0)).toEqual({ kind: 'mac', id: 'Glass' });
  });
});
