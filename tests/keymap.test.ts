import { describe, expect, it } from 'vitest';
import { handleKey, initialUi, rawTabStep, type KeyContext, type KeyInfo, type UiState } from '../src/ui/keymap.js';
import type { Suggestion } from '../src/ui/suggest.js';

const ctx: KeyContext = { hasApproval: false, hasViewer: false, overlay: false, page: 20, maxChatScroll: 50, suggestions: [], peopleCount: 3, menuSize: 0 };
const type = (ui: UiState, text: string, c = ctx): UiState => [...text].reduce((u, ch) => handleKey(u, ch, {}, c).ui, ui);
const key = (ui: UiState, k: KeyInfo, input = '', c = ctx) => handleKey(ui, input, k, c);
const sugg = (...values: string[]): Suggestion[] => values.map((v) => ({ label: v, hint: '', value: v, enter: 'complete' as const }));

describe('keymap: typing', () => {
  it('types and submits chat right away (no modes)', () => {
    const ui = type(initialUi, 'hi there');
    expect(ui.buffer).toBe('hi there');
    const res = key(ui, { return: true });
    expect(res.effect).toEqual({ type: 'submit', text: 'hi there' });
    expect(res.ui).toMatchObject({ buffer: '', history: ['hi there'] });
    expect(key(initialUi, { return: true }).effect).toBeUndefined();
  });

  it('edits with cursor keys and readline shortcuts', () => {
    let ui = type(initialUi, 'hello world');
    ui = key(ui, { leftArrow: true }).ui;
    ui = key(ui, { backspace: true }).ui;
    expect(ui.buffer).toBe('hello word');
    ui = key(ui, { ctrl: true }, 'e').ui;
    ui = key(ui, { ctrl: true }, 'w').ui;
    expect(ui.buffer).toBe('hello ');
    ui = key(ui, { ctrl: true }, 'a').ui;
    ui = key(ui, { rightArrow: true }).ui;
    ui = key(ui, { ctrl: true }, 'u').ui;
    expect(ui.buffer).toBe('ello ');
    expect(key({ ...ui, cursor: 0 }, { backspace: true }).ui.buffer).toBe('ello ');
    expect(key(ui, {}, 'a\nb').ui.buffer).toBe('a\nbello ');
    expect(key(ui, { ctrl: true }, 'z').ui).toBe(ui);
  });
});

describe('keymap: suggestions', () => {
  const c = { ...ctx, suggestions: sugg('/follow ', '/files') };

  it('completes a partial command on Enter instead of running it', () => {
    const res = key(type(initialUi, '/fo', c), { return: true }, '', c);
    expect(res.effect).toBeUndefined();
    expect(res.ui.buffer).toBe('/follow ');
  });
});

describe('keymap: menus', () => {
  const c = { ...ctx, menuSize: 3 };
  const welcome: UiState = { ...initialUi, menu: { menu: { kind: 'welcome' }, selected: 0 } };
  const person: UiState = { ...initialUi, menu: { menu: { kind: 'person', index: 1 }, selected: 0 } };

  it('Esc picks the safe default on the welcome screen but just closes other menus', () => {
    expect(key(welcome, { escape: true }, '', c).effect).toEqual({ type: 'menu_select', menu: { kind: 'welcome' }, index: 0 });
    expect(key(person, { escape: true }, '', c)).toEqual({ ui: { ...person, menu: undefined } });
  });
});

describe('keymap: global keys', () => {
  it('answers approvals with Ctrl+Y / Ctrl+N / Ctrl+T, never with plain letters', () => {
    const c = { ...ctx, hasApproval: true };
    expect(key(initialUi, { ctrl: true }, 'y', c).effect).toEqual({ type: 'approve', answer: 'yes' });
    expect(key(initialUi, { ctrl: true }, 'n', c).effect).toEqual({ type: 'approve', answer: 'no' });
    expect(key(initialUi, { ctrl: true }, 't', c).effect).toEqual({ type: 'approve', answer: 'always' });
    expect(key(initialUi, {}, 'y', c).ui.buffer).toBe('y');
  });

  it('answers approvals even while help is open', () => {
    const c = { ...ctx, overlay: true, hasApproval: true };
    expect(key(initialUi, { ctrl: true }, 'y', c).effect).toEqual({ type: 'approve', answer: 'yes' });
  });
});

describe('keymap: queue or send now', () => {
  it('Enter queues; Alt+Enter / Ctrl+Enter send right away', () => {
    const typed = [...'fix it'].reduce((u, ch) => handleKey(u, ch, {}, ctx).ui, initialUi);
    expect(handleKey(typed, '', { return: true }, ctx).effect).toEqual({ type: 'submit', text: 'fix it' });
    expect(handleKey(typed, '', { return: true, meta: true }, ctx).effect).toEqual({ type: 'submit', text: 'fix it', urgent: true });
    expect(handleKey(typed, '', { return: true, ctrl: true }, ctx).effect).toEqual({ type: 'submit', text: 'fix it', urgent: true });
  });

  it('types @ from Option chords when the terminal sends Option as Meta (Turkish, German, Spanish Macs)', () => {
    expect(key(initialUi, { meta: true }, 'q').ui.buffer).toBe('@');
    expect(key(initialUi, { meta: true }, 'l').ui.buffer).toBe('@');
    // Option+2 is "@" while you're typing; in an empty box it opens tab 2.
    expect(key({ ...initialUi, buffer: 'hi ', cursor: 3 }, { meta: true }, '2').ui.buffer).toBe('hi @');
    expect(key(initialUi, {}, 'q').ui.buffer).toBe('q');
  });
});

describe('keymap: quick tab keys', () => {
  it('recognises Ctrl+Tab from the built-in terminal (kitty and xterm forms)', () => {
    expect(rawTabStep('\x1b[9;5u')).toBe(1);
    expect(rawTabStep('\x1b[27;6;9~')).toBe(-1);
    expect(rawTabStep('\t')).toBeUndefined();
  });
});
