import { describe, expect, it } from 'vitest';
import { OnceEach, machineNotice, noticeKey, untag, withoutMirrors } from '../src/machines/attention.js';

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

describe('a friend’s request shown on several computers', () => {
  it('counts once: never where it only shows, nor there when this computer shows it', () => {
    const there = { approvals: [{ id: 'a1', task: 't1' }, { id: 'a2', task: 't2', mirror: 'z9' }], gateway: { tasks: [{ id: 't1' }, { id: 't2', mirrored: true as const }] }, inbox: [{ ref: 'a1' }, { ref: 'a2' }, {}] };
    expect(withoutMirrors(there)).toEqual({ approvals: [{ id: 'a1', task: 't1' }], gateway: { tasks: [{ id: 't1' }] }, inbox: [{ ref: 'a1' }, {}] });
    expect(withoutMirrors(there, [{ mirror: 'a1' }])).toEqual({ approvals: [], gateway: { tasks: [] }, inbox: [{}] });
  });
});
