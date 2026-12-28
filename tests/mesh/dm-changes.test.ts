import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DmBook } from '../../src/net/mesh/dms.js';

// Deleting, editing and clearing direct messages (BLG-425).

describe('DmBook changes', () => {
  const dirs: string[] = [];
  const book = (dir = mkdtempSync(path.join(tmpdir(), 'dms-'))): { dir: string; b: DmBook } => {
    dirs.push(dir);
    return { dir, b: new DmBook(dir) };
  };
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it('deletes, edits and clears, and reads it all back after a restart', () => {
    const { dir, b } = book();
    const a = b.compose('me', 'pal', 'first');
    const c = b.compose('me', 'pal', 'second');
    b.receive({ id: 'theirs-000001', from: 'pal', to: 'me', text: 'hi', ts: 3 });
    // Only your own can go from their Mac, or be edited.
    expect(() => b.delete('pal', 'theirs-000001', true)).toThrow(/own/);
    expect(() => b.edit('pal', 'theirs-000001', 'no')).toThrow(/own/);

    expect(b.delete('pal', a.id, false)).toBeUndefined();
    const { dm, change } = b.edit('pal', c.id, 'second, fixed');
    expect(dm).toMatchObject({ text: 'second, fixed' });
    expect(change).toMatchObject({ to: 'pal', id: c.id, text: 'second, fixed' });
    // Not delivered yet: the outbox carries the new text.
    expect(b.waiting('pal').find((o) => o.id === c.id)?.text).toBe('second, fixed');

    const again = new DmBook(dir);
    expect(again.history('pal').map((m) => m.text)).toEqual(['second, fixed', 'hi']);
    expect(again.pendingChanges('pal')).toHaveLength(1);
    // A resend of a deleted message stays gone.
    expect(again.receive({ id: 'theirs-000001', from: 'pal', to: 'me', text: 'hi', ts: 3 })).toBe(false);

    expect(again.clear('pal')).toBe(2);
    expect(new DmBook(dir).history('pal')).toEqual([]);
  });

  it('deleting for both of you takes it off the outbox and queues one change per message', () => {
    const { b } = book();
    const m = b.compose('me', 'pal', 'oops');
    b.edit('pal', m.id, 'oops 2');
    const change = b.delete('pal', m.id, true);
    expect(change).toMatchObject({ id: m.id });
    expect(change?.text).toBeUndefined();
    expect(b.waiting('pal')).toEqual([]);
    expect(b.pendingChanges('pal')).toHaveLength(1);
    b.changeDelivered('pal', m.id, change!.at);
    expect(b.pendingChanges('pal')).toEqual([]);
  });

  it("takes a friend's changes to their own messages only, and never an older edit", () => {
    const { b } = book();
    const mine = b.compose('me', 'pal', 'mine');
    b.receive({ id: 'theirs-000001', from: 'pal', to: 'me', text: 'v1', ts: 1 });
    expect(b.changed('pal', { id: mine.id, at: 5 })).toBeNull();
    expect(b.changed('pal', { id: 'theirs-000001', text: 'v3', at: 30 })).toMatchObject({ text: 'v3', edited: 30 });
    expect(b.changed('pal', { id: 'theirs-000001', text: 'v2', at: 20 })).toBeNull();
    expect(b.changed('pal', { id: 'theirs-000001', at: 40 })).toBeUndefined();
    expect(b.changed('pal', { id: 'theirs-000001', at: 40 })).toBeNull();
    expect(b.history('pal').map((m) => m.text)).toEqual(['mine']);
  });
});
