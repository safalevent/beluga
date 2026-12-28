import { describe, expect, it } from 'vitest';
import { LIVE_STEP_MAX, liveStep } from '../../src/shared/live-step.js';
import { LinkMessage } from '../../src/net/mesh/wire.js';

/** BLG-1191: what an agent answering in a chat is doing, for everyone in the chat. */

describe('a step in a few words', () => {
  it('comes from the tool’s name only: no path, command or text crosses', () => {
    expect(liveStep('Bash cat ~/secret/notes.txt')).toBe('Running a command');
    expect(liveStep('Read src/payments/keys.ts')).toBe('Reading files');
    expect(liveStep('Edit src/app.ts')).toBe('Editing files');
    expect(liveStep('Grep password')).toBe('Looking through files');
    expect(liveStep('WebSearch beluga release')).toBe('Searching the web');
    expect(liveStep('WebFetch https://example.com/private')).toBe('Reading a web page');
    expect(liveStep('mcp__claude-in-chrome__computer')).toBe('Using the browser');
    expect(liveStep('mcp__beluga_phone__phone_screenshot')).toBe('Taking a screenshot');
    expect(liveStep('mcp__beluga_phone__phone_tap')).toBe('Using the phone');
    expect(liveStep('ask_person mia')).toBe('Asking a friend’s agent');
    expect(liveStep('mcp__beluga__send_file')).toBe('Moving files');
    expect(liveStep('task_update BLG-1')).toBe('Updating the board');
    expect(liveStep('mcp__linear__create_issue secret title')).toBe('Using a tool');
    expect(liveStep('SomethingNew x')).toBe('Working');
    expect(liveStep('')).toBe('Working');
    for (const line of ['Bash rm -rf /Users/kay/thing', 'Read /Users/kay/.env']) expect(liveStep(line)).not.toMatch(/Users|rm|env/);
  });
});

describe('the live frame', () => {
  it('carries the step and count; an older Mac’s has neither, and a bad one is dropped alone', () => {
    expect(LinkMessage.parse({ t: 'live', for: 'm1', state: 'thinking', step: 'Reading files', n: 3 })).toMatchObject({ step: 'Reading files', n: 3 });
    const old = LinkMessage.parse({ t: 'live', for: 'm1', state: 'thinking' });
    expect(old).not.toHaveProperty('step');
    expect(old).not.toHaveProperty('n');
    const bad = LinkMessage.parse({ t: 'live', for: 'm1', state: 'thinking', step: 'x'.repeat(LIVE_STEP_MAX + 1), n: -1 });
    expect(bad).toMatchObject({ t: 'live', for: 'm1', state: 'thinking' });
    expect((bad as { step?: string }).step).toBeUndefined();
    expect((bad as { n?: number }).n).toBeUndefined();
  });
});
