import { describe, expect, it } from 'vitest';
import { askCardMode, chipWords } from '../packages/mac/src/chat/ask-card-model.js';

const base = { waiting: 1, cardOn: true, muted: false, opened: false };

describe('the card above the message box (BLG-76)', () => {
  it('shows the cards by default', () => expect(askCardMode(base)).toBe('cards'));
  it('shows nothing when nothing waits', () => expect(askCardMode({ ...base, waiting: 0, cardOn: false })).toBe('none'));
  it('shows a chip when the setting is off or the chat is muted', () => {
    expect(askCardMode({ ...base, cardOn: false })).toBe('chip');
    expect(askCardMode({ ...base, muted: true })).toBe('chip');
  });
  it('opens the cards from the chip', () => expect(askCardMode({ ...base, muted: true, opened: true })).toBe('cards'));
  it('says how many wait, and that the chat is muted', () => {
    expect(chipWords(2, false)).toBe('2 waiting');
    expect(chipWords(1, true)).toBe('1 waiting · muted');
    expect(chipWords(1, true, 'in threads')).toBe('1 waiting in threads · muted');
  });
});
