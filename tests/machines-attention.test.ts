import { describe, expect, it } from 'vitest';
import { OnceEach, machineNotice, noticeKey, untag } from '../src/machines/attention.js';

/**
 * One bell for every computer (BLG-790): a computer's notice shown once, with its name, what it's
 * about tagged with the computer so opening or answering it acts there, and every computer's
 * counts added to this Mac's.
 */

const AWS = 'de30a1c0ffee0002';

describe('a computer’s notice through this app', () => {
  it('says which computer, and tags what it’s about with it', () => {
    const shown = machineNotice({ id: AWS, name: 'build-box' }, { title: 'Claude asks', body: 'Run the migration?', sound: true, channel: 'ws:w1', approval: 'a1' });
    expect(shown.title).toBe('build-box · Claude asks');
    expect(shown.body).toBe('Run the migration?');
    expect(untag(shown.channel)).toEqual({ machine: AWS, id: 'ws:w1' });
    expect(untag(shown.approval)).toEqual({ machine: AWS, id: 'a1' });
    expect(shown.task).toBeUndefined();
  });

  it('notifies once per item, however many times it comes, and again once it’s old', () => {
    const once = new OnceEach(60_000);
    const raw = { title: 'Claude asks', body: 'Run it?', sound: true, approval: 'a1' };
    expect(once.first(noticeKey(AWS, raw), 0)).toBe(true);
    expect(once.first(noticeKey(AWS, raw), 1_000)).toBe(false);
    // The same words from another computer are another item.
    expect(once.first(noticeKey('0123456789abcdef', raw), 1_000)).toBe(true);
    expect(once.first(noticeKey(AWS, raw), 61_001)).toBe(true);
  });
});
