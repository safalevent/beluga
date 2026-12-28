import { describe, expect, it } from 'vitest';
import { handleKey, initialUi, type KeyContext, type KeyInfo, type UiState } from '../src/ui/keymap.js';

const ctx: KeyContext = { hasApproval: false, hasViewer: false, overlay: false, page: 20, maxChatScroll: 50, suggestions: [], peopleCount: 3, menuSize: 0 };
const key = (ui: UiState, k: KeyInfo, input = '', c = ctx) => handleKey(ui, input, k, c);

describe('keymap: global keys', () => {
  it('answers approvals with Ctrl+Y / Ctrl+N / Ctrl+T, never with plain letters', () => {
    const c = { ...ctx, hasApproval: true };
    expect(key(initialUi, { ctrl: true }, 'y', c).effect).toEqual({ type: 'approve', answer: 'yes' });
    expect(key(initialUi, { ctrl: true }, 'n', c).effect).toEqual({ type: 'approve', answer: 'no' });
    expect(key(initialUi, { ctrl: true }, 't', c).effect).toEqual({ type: 'approve', answer: 'always' });
    expect(key(initialUi, {}, 'y', c).ui.buffer).toBe('y');
  });
});
