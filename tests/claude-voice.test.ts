import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useClaudeCodeFromPath } from '../src/agent/claude-code.js';
import { ClaudeVoice, readVoiceScreen, voiceArgs } from '../src/agent/claude-voice.js';
import { trustFolder } from '../src/agent/runtime/claude/terminal.js';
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

  it('never takes the trust question for the box: Space must not answer it', () => {
    expect(readVoiceScreen([RULE, ' Accessing workspace:', ' ❯ No, exit', '   Yes, I trust this folder'])).toMatchObject({ ready: false, asks: true });
    expect(readVoiceScreen([' Choose the text style', '   Auto', ' ❯ ✔ Dark mode', '   Light mode']).asks).toBe(true);
    expect(readVoiceScreen([' Claude Code v2.1.357']).asks).toBeUndefined();
  });

  it('says what went wrong, from around the box and never from your words', () => {
    expect(readVoiceScreen([...box('❯ '), '  Microphone access is denied. To enable it, go to Settings']).trouble).toBe('microphone');
    expect(readVoiceScreen([...box('❯ '), '  Voice connection failed. Check your network']).trouble).toBe('connection');
    expect(readVoiceScreen(box('❯ my voice connection failed')).trouble).toBeUndefined();
  });
});

describe('Claude Code as dictation starts it', () => {
  it('runs the hook without a shell: Windows has no one shell for it', () => {
    const args = voiceArgs('tr', { command: 'C:\\Beluga\\node.exe', args: ['hook.mjs', 'C:\\it’s here\\out.json'] });
    const settings = JSON.parse(args.at(-1)!) as { hooks: { UserPromptSubmit: [{ hooks: [Record<string, unknown>] }] } };
    expect(settings.hooks.UserPromptSubmit[0].hooks[0]).toMatchObject({ command: 'C:\\Beluga\\node.exe', args: ['hook.mjs', 'C:\\it’s here\\out.json'] });
  });

  it('has its first run’s questions answered, also in a folder trusted before', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'beluga-voice-'));
    const file = path.join(dir, '.claude.json');
    trustFolder(dir, file);
    trustFolder(dir, file, { hasCompletedOnboarding: true });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ hasCompletedOnboarding: true, projects: { [dir]: { hasTrustDialogAccepted: true } } });
    rmSync(dir, { recursive: true, force: true });
  });
});

/** A stand-in for Claude Code: signed in, and in a terminal it does what `acts` says (sh). */
describe.skipIf(process.platform === 'win32')('a dictation that gives no words', () => {
  let dir: string;
  let said: string[];
  const voiceWith = (acts: string): ClaudeVoice => {
    const bin = path.join(dir, 'claude');
    const line = '────────────────────';
    writeFileSync(bin, `#!/bin/sh\ncase "$1" in auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit;; --version) echo 2.1.301; exit;; esac\nstty raw -echo\nbox() { printf '\\033[2J\\033[H${line}\\r\\n❯ %s\\r\\n${line}\\r\\n%s\\r\\n' "$1" "$2"; }\nkey() { dd bs=1 count=1 2>/dev/null >/dev/null; }\n${acts}\nsleep 30\n`);
    chmodSync(bin, 0o755);
    useClaudeCodeFromPath(bin);
    return new ClaudeVoice(() => path.join(dir, 'voice'));
  };
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'beluga-voice-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
    said = [];
    vi.spyOn(console, 'warn').mockImplementation((line: string) => void said.push(line));
  });
  afterEach(() => {
    useClaudeCodeFromPath(undefined);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('never opened: a question on its screen ends it, and the app hears why', async () => {
    const voice = voiceWith("printf ' Choose the text style\\r\\n ❯ Dark mode\\r\\n'");
    await expect(voice.start('en')).rejects.toMatchObject({ why: 'question' });
    expect(await voice.status()).toEqual({ available: false, why: 'question' });
    expect(said).toEqual([expect.stringMatching(/^\[dictation\] Claude Code never opened: question after/)]);
  });

  it('opened but did not listen', async () => {
    const voice = voiceWith("box '' ''\nkey\nbox '' 'Microphone access is denied.'");
    await expect(voice.start('en')).rejects.toMatchObject({ why: 'microphone' });
    expect(said).toEqual([expect.stringMatching(/opened but did not listen: microphone/)]);
  });

  it('its hook brings nothing back: the words on its screen stand in, and never reach the log', async () => {
    const voice = voiceWith("box '' ''\nkey\nbox 'my secret words' '● REC · tap to send'\nkey\nbox 'my secret words' ''");
    const { id } = await voice.start('en');
    expect(voice.words(id)).toEqual({ text: 'my secret words', listening: true });
    expect(await voice.stop(id)).toEqual({ text: 'my secret words' });
    voice.cancel();
    expect(said.join()).not.toContain('secret');
  }, 15_000);
});

describe('who writes it down', () => {
  it('stays on the computer when you picked its model, another microphone, or a language Claude doesn’t know', () => {
    const its = { model: 'suggested', mic: '', language: 'auto', locale: 'tr-TR' };
    expect(triesClaude(its)).toBe(true);
    expect(triesClaude({ ...its, model: 'tinyasr' })).toBe(false);
    expect(triesClaude({ ...its, mic: 'usb' })).toBe(false);
    expect(triesClaude({ ...its, model: 'claude', language: 'zh' })).toBe(false);
    expect([claudeVoiceLanguage('auto', 'tr-TR'), claudeVoiceLanguage('auto', 'zh-CN'), claudeVoiceLanguage('de', 'tr-TR')]).toEqual(['tr', 'en', 'de']);
  });
});
