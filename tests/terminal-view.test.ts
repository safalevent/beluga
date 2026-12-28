import { describe, expect, it } from 'vitest';
import { itermChord, itermKeys, menuEquivalentChord } from '../src/terminal/import/keys.js';
import { centerShows, hasAgentTurn, sendsToTerminal } from '../packages/mac/src/lib/convo-mode.js';
import { type AppState, initialState } from '../src/core/store.js';

describe('how a conversation shows', () => {
  it('starts as the chat until the first message opens the terminal, and waits on a turn in the chat (BLG-553)', () => {
    const fresh = { turnRunning: false, driving: false, started: false, picked: false };
    expect(centerShows('terminal', fresh)).toBe('fresh');
    expect(centerShows('both', fresh)).toBe('fresh');
    expect(centerShows('terminal', { ...fresh, started: true })).toBe('terminal');
    // Picked for it yourself: it opens at once.
    expect(centerShows('terminal', { ...fresh, picked: true })).toBe('terminal');
    expect(centerShows('terminal', { ...fresh, turnRunning: true, started: true })).toBe('waiting');
    expect(centerShows('both', { ...fresh, turnRunning: true })).toBe('waiting');
    // A terminal already driving stays, and the chat is the chat.
    expect(centerShows('terminal', { turnRunning: true, driving: true, started: false, picked: false })).toBe('terminal');
    expect(centerShows('chat', fresh)).toBe('chat');
  });

  it('sends a fresh conversation’s first message to its terminal, only when it shows as one', () => {
    const base = initialState('room', 'auto');
    const ws = { id: 'w1', kind: 'worktree', path: '/w' };
    const state = { ...base, projects: [{ id: 'p', root: '/p', workspaces: [ws] }] } as unknown as AppState;
    const prefs = { termView: true, convoModes: {}, convoDefault: 'terminal' as const };
    expect(sendsToTerminal(state, prefs, 'ws:w1')).toBe(true);
    expect(sendsToTerminal(state, { ...prefs, termView: false }, 'ws:w1')).toBe(false);
    expect(sendsToTerminal(state, { ...prefs, convoModes: { w1: 'chat' } }, 'ws:w1')).toBe(false);
    // Switched to Terminal by hand: it's open already, so the message is typed there, not handed.
    expect(sendsToTerminal(state, { ...prefs, convoModes: { w1: 'terminal' } }, 'ws:w1')).toBe(false);
    expect(sendsToTerminal(state, prefs, 'room')).toBe(false);
    // Once its agent has had a turn, a message is the terminal's own business (or the chat's).
    const started = { ...state, log: [{ id: 'a', type: 'agent', channel: 'ws:w1', status: 'done', text: 'hi', steps: [], subagents: [], ts: 1 }] } as unknown as AppState;
    expect(hasAgentTurn(started.log, 'ws:w1')).toBe(true);
    expect(sendsToTerminal(started, prefs, 'ws:w1')).toBe(false);
    // A new one, made with this message: on your default, not on Codex.
    expect(sendsToTerminal(state, prefs, 'draft')).toBe(true);
    expect(sendsToTerminal(state, prefs, 'draft', 'codex')).toBe(false);
    expect(sendsToTerminal(state, { ...prefs, convoDefault: 'chat' }, 'draft')).toBe(false);
  });
});

describe('the terminal’s keys', () => {
  it('reads iTerm2’s key mappings and menu shortcuts', () => {
    expect(itermChord('0xf702-0x280000')).toBe('Alt+Left');
    expect(itermChord('0x64-0x100000-0x2')).toBe('Cmd+D');
    expect(menuEquivalentChord('@$d')).toBe('Shift+Cmd+D');
    expect(menuEquivalentChord('@~')).toBe('Alt+Cmd+Right');
    const root = {
      GlobalKeyMap: { '0xf702-0x280000': { Action: 10, Text: 'b' }, '0x61-0x40000': { Action: 11, Text: '0x1 0x2' }, '0x71-0x100000': { Action: 99, Text: '' } },
      NSUserKeyEquivalents: { 'Split Vertically with Current Profile': '@e', 'Some Other Menu': '@j' },
    };
    const profile = { 'Keyboard Map': { '0xf703-0x280000': { Action: 12, Text: 'hi\\n' } } };
    const { keys, skipped } = itermKeys(root, profile);
    expect(keys).toEqual(
      expect.arrayContaining([
        { chord: 'Alt+Left', action: 'text:\x1bb' },
        { chord: 'Ctrl+A', action: 'text:\x01\x02' },
        { chord: 'Alt+Right', action: 'text:hi\n' },
        { chord: 'Cmd+E', action: 'split_right' },
      ]),
    );
    expect(skipped).toBe(2);
  });
});
