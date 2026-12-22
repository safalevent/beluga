import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { editSession, isDirty, markSaved, setDraft, startEditing, stopEditing, textToSave } from '../packages/mac/src/views/reader/edit-store.js';

describe('edit sessions', () => {
  const at = { owner: 'me', share: 'ws-1', path: 'src/a.ts' };

  it('start read-only, become dirty when you type, keep the file’s CRLF when saved', async () => {
    expect(editSession(at)).toBeUndefined();
    const s = startEditing(at, 'ws1', 'one\r\ntwo\r\n');
    expect(s.draft).toBe('one\ntwo\n');
    expect(await s.baseHash).toBe(createHash('sha256').update('one\r\ntwo\r\n').digest('hex'));
    expect(isDirty(editSession(at))).toBe(false);
    setDraft(s.key, 'one\ntwo\nthree\n');
    const now = editSession(at)!;
    expect(isDirty(now)).toBe(true);
    expect(textToSave(now)).toBe('one\r\ntwo\r\nthree\r\n');
    markSaved(s.key, textToSave(now), 'h');
    expect(isDirty(editSession(at))).toBe(false);
    expect(await editSession(at)!.baseHash).toBe('h');
    stopEditing(s.key);
    expect(editSession(at)).toBeUndefined();
  });
});
