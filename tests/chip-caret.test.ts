import { describe, expect, it } from 'vitest';
import { apartFromChips, chipToDelete, snapToChips } from '../packages/mac/src/chat/chip-caret.js';
import { mentionGoesOn, type MentionWorld, splitMentions } from '../packages/mac/src/chat/mentions.js';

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

  describe('a mention that names something can still be typed on to a longer name (BLG-1844)', () => {
    const task = (key: string) => ({ key, title: key, status: 'todo' });
    const world: MentionWorld = {
      friends: [{ name: 'ata', peerId: 'p1' }, { name: 'atakan', peerId: 'p2' }],
      peers: [],
      projects: [],
      workspaces: [],
      tasks: [task('BLG-6'), task('BLG-69'), task('BLG-694')],
      entries: (dir) => (dir === '' ? [{ name: 'src', dir: true }] : dir === 'src' ? [{ name: 'auth.ts', dir: false }] : undefined) as never,
    };
    /** The box after typing `keys` one by one, each at the end, as use-chip-caret.ts does. */
    const type = (keys: string): string =>
      [...keys].reduce((text, key) => {
        let at = 0;
        const chips = splitMentions(text, world).flatMap((p) => {
          const start = at;
          at += 'ref' in p ? p.raw.length : p.text.length;
          return 'ref' in p ? [{ start, end: at, goesOn: (t: string) => mentionGoesOn(p, t, world) }] : [];
        });
        return text + (apartFromChips(chips, text.length, text.length, key, text) ?? key);
      }, '');
    const named = (text: string) => splitMentions(text, world).flatMap((p) => ('ref' in p ? [p.ref.label] : []));

    it('task keys that begin other keys', () => {
      expect(type('see @blg-69')).toBe('see @blg-69');
      expect(named(type('see @blg-69'))).toEqual(['BLG-69']);
      expect(named(type('@blg-694 now'))).toEqual(['BLG-694']);
      // The short one still tags, with a space, a full stop or a letter after it.
      expect(named(type('@blg-6'))).toEqual(['BLG-6']);
      expect(named(type('@blg-6 now'))).toEqual(['BLG-6']);
      expect(type('@blg-6x')).toBe('@blg-6 x');
      // A key the board doesn't have never becomes the shorter one.
      expect(named(type('@blg-67'))).toEqual([]);
    });

    it('people and paths', () => {
      expect(named(type('@atakan'))).toEqual(['atakan']);
      expect(type('@atax')).toBe('@ata x');
      expect(type('@src/auth.ts')).toBe('@src/auth.ts');
    });
  });
});
