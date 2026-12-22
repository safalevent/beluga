import { describe, expect, it } from 'vitest';
import { cleanText, wrapBuffer } from '../src/ui/composer-text.js';
import { handleKey, initialUi, insertText, type KeyContext, type KeyInfo, type UiState } from '../src/ui/keymap.js';

const ctx: KeyContext = { hasApproval: false, hasViewer: false, overlay: false, page: 20, maxChatScroll: 0, suggestions: [], peopleCount: 1, menuSize: 0 };
const at = (buffer: string, cursor = buffer.length): UiState => ({ ...initialUi, buffer, cursor });
const key = (ui: UiState, k: KeyInfo, input = '', c: KeyContext = ctx) => handleKey(ui, input, k, c).ui;
const texts = (buffer: string, width: number): string[] => wrapBuffer(buffer, width).map((r) => buffer.slice(r.start, r.end));

describe('composer: wrapping', () => {
  it('wraps at spaces, breaks long words, and keeps newlines', () => {
    expect(texts('hello there world', 11)).toEqual(['hello ', 'there world']);
    expect(texts('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(texts('one\n\ntwo', 10)).toEqual(['one', '', 'two']);
    expect(texts('', 10)).toEqual(['']);
    expect(texts('日本語です', 4)).toEqual(['日本', '語で', 'す']);
  });

});

describe('composer: lines', () => {
  it('pastes keep their lines; typed "text\\r" still sends', () => {
    expect(insertText(at('x', 0), 'a\r\nb\tc\x1b').buffer).toBe('a\nb  cx');
    const pasted = handleKey(at(''), 'l1\rl2\r', {}, ctx);
    expect(pasted.effect).toBeUndefined();
    expect(pasted.ui.buffer).toBe('l1\nl2\n');
    expect(handleKey(at('hi'), ' there\r', {}, ctx).effect).toEqual({ type: 'submit', text: 'hi there' });
  });

  it('↑↓ move between rows, and recall history only from the first/last row', () => {
    const ui = { ...at('abc\ndef', 6), history: ['old'] };
    const up = key(ui, { upArrow: true });
    expect(up.cursor).toBe(2);
    expect(key(up, { upArrow: true }).buffer).toBe('old');
    expect(key(up, { downArrow: true }).cursor).toBe(6);
    const wrapped = { ...ctx, composerWidth: 6 };
    expect(key(at('hello there', 9), { upArrow: true }, '', wrapped).cursor).toBe(3);
  });

});
