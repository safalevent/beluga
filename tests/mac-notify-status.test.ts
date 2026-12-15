import { describe, expect, it } from 'vitest';
import { type NotificationAccess, notifyStatus, testOutcome } from '../packages/mac/src/lib/sounds/access-model.js';
import { isTestNotice } from '../packages/mac/src/lib/brand.js';
import { TEST_WINDOW_MS, testTone } from '../packages/mac/src/lib/sounds/test-sound.js';

/**
 * Settings › Notifications in the Mac app: the status line at the top (what macOS and Beluga's
 * own switches let through, and the button that fixes it), what a test notification reports,
 * and the test's sound, which the window plays itself so you hear it whatever macOS does.
 */

const allowed: NotificationAccess = { state: 'allowed', alerts: true, sound: true, focus: 'off' };
const own = { desktop: true, quietUntil: null };

describe('the status line', () => {
  it('names banners or sound being off, banners first', () => {
    expect(notifyStatus({ ...allowed, alerts: false, sound: false }, own)).toMatchObject({ title: 'Banners are off in macOS', action: 'notifications' });
    expect(notifyStatus({ ...allowed, sound: false }, own)).toMatchObject({ title: 'Sounds are off in macOS', action: 'notifications' });
  });

  it('macOS blocking them comes before a Focus', () => {
    expect(notifyStatus({ ...allowed, state: 'off', focus: 'on' }, own).title).toBe('Blocked by macOS');
  });

  it('then Beluga’s own switches', () => {
    expect(notifyStatus(allowed, { desktop: false, quietUntil: null })).toMatchObject({ tone: 'muted', title: 'Desktop notifications are off' });
    const quiet = notifyStatus(allowed, { desktop: true, quietUntil: 'until 15:00' });
    expect(quiet.title).toBe('Beluga’s Do Not Disturb is on');
    expect(quiet.detail).toContain('until 15:00');
    // macOS comes first: turning Beluga's switch on wouldn't help.
    expect(notifyStatus({ ...allowed, state: 'off' }, { desktop: false, quietUntil: null }).title).toBe('Blocked by macOS');
  });

});

describe('what a test notification reports', () => {
  it('never claims it showed when macOS held it', () => {
    expect(testOutcome({ ...allowed, state: 'off' }, null)).toMatchObject({ tone: 'warn', text: 'Sent, but macOS blocked it.', action: 'notifications' });
    expect(testOutcome({ ...allowed, alerts: false }, null).text).toContain('banners are off');
    expect(testOutcome({ ...allowed, sound: false }, null).text).toContain('silent');
    expect(testOutcome({ ...allowed, focus: 'on', focusName: 'Work' }, null)).toMatchObject({ tone: 'warn', text: 'Sent, but Work is holding it in Notification Center, muted.', action: 'focus' });
    // Not a warning when macOS just won't say: where to look, and what to open if nothing shows.
    const unknown = testOutcome({ ...allowed, state: 'notAsked' }, null);
    expect(unknown).toMatchObject({ tone: 'ok', action: 'notifications' });
    expect(unknown.text).toContain('clicking in Beluga closes it');
  });

});

describe('the test’s sound', () => {
  const coin = { kind: 'chip', id: 'coin' } as const;

  it('is played by the window on the click, and not again when the notification arrives', () => {
    expect(testTone({ sound: true, tone: coin }, true, 1_000, Number.NEGATIVE_INFINITY)).toEqual(coin);
    expect(testTone({ sound: true, tone: coin }, false, 3_000, 1_000)).toBeNull();
  });

  it('a test asked for elsewhere (the terminal app) is played when it arrives', () => {
    expect(testTone({ sound: true, tone: coin }, false, 100_000, Number.NEGATIVE_INFINITY)).toEqual(coin);
    expect(testTone({ sound: true, tone: coin }, false, 1_000 + TEST_WINDOW_MS, 1_000)).toEqual(coin);
    // An older daemon that only says "with sound": the default.
    expect(testTone({ sound: true }, false, 100_000, 0)).toEqual({ kind: 'mac', id: 'Glass' });
  });

  it('None stays silent', () => {
    expect(testTone({ sound: false, tone: { kind: 'none' } }, true, 0, 0)).toBeNull();
    expect(testTone({ sound: false }, true, 0, 0)).toBeNull();
  });

  it('is told apart from other notifications by its title', () => {
    expect(isTestNotice({ title: 'Notifications work' })).toBe(true);
    expect(isTestNotice({ title: 'Claude finished', tag: 'test' })).toBe(true);
    expect(isTestNotice({ title: 'Claude finished' })).toBe(false);
  });
});
