import { describe, expect, it } from 'vitest';
import { handleKey, initialUi, insertText, type KeyContext, type UiState } from '../src/ui/keymap.js';

const ctx: KeyContext = { hasApproval: false, hasViewer: false, overlay: false, page: 20, maxChatScroll: 0, suggestions: [], peopleCount: 1, menuSize: 0 };
const at = (buffer: string, cursor = buffer.length): UiState => ({ ...initialUi, buffer, cursor });

describe('composer: lines', () => {
  it('pastes keep their lines; typed "text\\r" still sends', () => {
    expect(insertText(at('x', 0), 'a\r\nb\tc\x1b').buffer).toBe('a\nb  cx');
    const pasted = handleKey(at(''), 'l1\rl2\r', {}, ctx);
    expect(pasted.effect).toBeUndefined();
    expect(pasted.ui.buffer).toBe('l1\nl2\n');
    expect(handleKey(at('hi'), ' there\r', {}, ctx).effect).toEqual({ type: 'submit', text: 'hi there' });
  });
});
