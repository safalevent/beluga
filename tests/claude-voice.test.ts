import { describe, expect, it } from 'vitest';
import { readVoiceScreen, readVoiceStatus } from '../src/agent/claude-voice.js';
import { claudeVoiceLanguage, triesClaude } from '../src/shared/claude-voice.js';

const RULE = '─'.repeat(60);
const box = (...words: string[]): string[] => [' Claude Code v2.1.357', RULE, ...words, RULE];

describe('Claude Code’s screen', () => {
  it('reads the box: its words across lines, its example as empty, and whether it records', () => {
    expect(readVoiceScreen([...box('❯ Try "fix lint errors"'), '  auto mode on'])).toEqual({ ready: true, recording: false, paused: false, words: '' });
    expect(readVoiceScreen([...box('❯ Merhaba, lütfen', '  ayarları aç█'), '  ● REC · tap to send'])).toEqual({ ready: true, recording: true, paused: false, words: 'Merhaba, lütfen ayarları aç' });
    // Said, not shown by Claude Code: "REC" in the words isn't recording.
    expect(readVoiceScreen([...box('❯ press REC'), '  auto mode on']).recording).toBe(false);
    // 2.1.358 draws it at the end of the last line on a Mac (its dot is ⏺ there), and above the box elsewhere.
    expect(readVoiceScreen([...box('❯ ▁'), '  ⏵⏵ auto mode on (shift+tab to cycle)          ⏺ REC · tap to send'])).toEqual({ ready: true, recording: true, paused: false, words: '' });
    expect(readVoiceScreen(['  ● REC · tap to send', ...box('❯ Merhaba')]).recording).toBe(true);
    // An account or a folder called REC isn't recording.
    expect(readVoiceScreen([' Claude Max · REC Studio', ' ~/REC', ...box('❯ Merhaba')]).recording).toBe(false);
  });

  it('knows when it stopped by itself, so it can go on after the words it has', () => {
    expect(readVoiceScreen([...box('❯ So far so good'), '  dictation stopped at its 10m limit · Space to resume'])).toEqual({ ready: true, recording: false, paused: true, words: 'So far so good' });
    expect(readVoiceScreen(['  dictation stopped at its 10m limit · Space to resume', ...box('❯ So far so good')])).toMatchObject({ recording: false, paused: true });
    expect(readVoiceScreen([...box('❯ dictation stopped'), '  ● REC · tap to send'])).toMatchObject({ recording: true, paused: false });
  });

  it('never takes the trust question for the box: Space must not answer it', () => {
    expect(readVoiceScreen([RULE, ' Accessing workspace:', ' ❯ No, exit', '   Yes, I trust this folder']).ready).toBe(false);
  });
});

describe('who writes it down', () => {
  it('Claude only on a claude.ai sign-in and a version with tap mode', () => {
    const on = (authMethod: string, loggedIn = true): string => JSON.stringify({ loggedIn, authMethod });
    expect(readVoiceStatus(on('claude.ai'), '2.1.357 (Claude Code)')).toEqual({ available: true });
    expect(readVoiceStatus(on('api_key'), '2.1.357 (Claude Code)').why).toBe('not_subscription');
    expect(readVoiceStatus(on('claude.ai', false), '2.1.357 (Claude Code)').why).toBe('signed_out');
    expect(readVoiceStatus(on('claude.ai'), '2.1.99 (Claude Code)').why).toBe('old');
  });

  it('stays on the computer when you picked its model, another microphone, or a language Claude doesn’t know', () => {
    const its = { model: 'suggested', mic: '', language: 'auto', locale: 'tr-TR' };
    expect(triesClaude(its)).toBe(true);
    expect(triesClaude({ ...its, model: 'whisper-turbo' })).toBe(false);
    expect(triesClaude({ ...its, mic: 'usb' })).toBe(false);
    expect(triesClaude({ ...its, model: 'claude', language: 'zh' })).toBe(false);
    expect([claudeVoiceLanguage('auto', 'tr-TR'), claudeVoiceLanguage('auto', 'zh-CN'), claudeVoiceLanguage('de', 'tr-TR')]).toEqual(['tr', 'en', 'de']);
  });
});
