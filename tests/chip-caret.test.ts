import { describe, expect, it } from 'vitest';
import { apartFromChips, chipToDelete, snapToChips } from '../packages/mac/src/chat/chip-caret.js';

// "see worktree:wt-abc123 here": the chip's words are 4–22.
const chip = { start: 4, end: 22 };
const spans = [chip];

describe('the words under a chip in the message box are one piece (BLG-887)', () => {
  it('a selection that cuts into a chip grows to take all of it', () => {
    expect(snapToChips(spans, { anchor: 0, focus: 8 })).toEqual({ anchor: 0, focus: 22 });
    expect(snapToChips(spans, { anchor: 25, focus: 10 })).toEqual({ anchor: 25, focus: 4 });
    // A double click on a word inside it.
    expect(snapToChips(spans, { anchor: 13, focus: 16 })).toEqual({ anchor: 4, focus: 22 });
  });

  it('Backspace after a chip, or Delete before it, takes it whole', () => {
    expect(chipToDelete(spans, 22, 22, 'Backspace')).toEqual(chip);
    expect(chipToDelete(spans, 4, 4, 'Delete')).toEqual(chip);
    expect(chipToDelete(spans, 4, 4, 'Backspace')).toBeUndefined();
    expect(chipToDelete(spans, 22, 22, 'Delete')).toBeUndefined();
    // A selection deletes as it is (it has already grown to whole chips).
    expect(chipToDelete(spans, 0, 22, 'Backspace')).toBeUndefined();
  });

  it('typing against a chip puts a space between, so it stays a chip (BLG-1395)', () => {
    const before = 'see worktree:wt-abc123';
    expect(apartFromChips(spans, 22, 22, 'x', before)).toBe(' x');
    expect(apartFromChips(spans, 4, 4, 'x', 'see ')).toBe('x ');
    // A space, or punctuation after it, already keeps it apart.
    expect(apartFromChips(spans, 22, 22, ' ', before)).toBeUndefined();
    expect(apartFromChips(spans, 22, 22, ',', before)).toBeUndefined();
    expect(apartFromChips(spans, 4, 4, ' ', 'see ')).toBeUndefined();
    // A chip whose words end in a space (a picked command), and anywhere else, as usual.
    expect(apartFromChips(spans, 22, 22, 'x', '/review ')).toBeUndefined();
    expect(apartFromChips(spans, 25, 25, 'x', before)).toBeUndefined();
    expect(apartFromChips(spans, 0, 22, 'x', '')).toBeUndefined();
  });
});
