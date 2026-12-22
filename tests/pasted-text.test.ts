import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_PASTE_CHARS as CORE_MAX, savePastedText } from '../src/core/attachments.js';
import { sentFiles, withSentFiles } from '../src/core/sent-files.js';
import { fenceFor, pastedInline, pastedWords } from '../packages/mac/src/chat/pasted-text.js';

const lines = (n: number, each = 'a line of the conversation'): string => Array.from({ length: n }, (_, i) => `${i + 1}: ${each}`).join('\n');

/** A very long paste goes as a file: a chip in the box, its first lines and its path in the message (BLG-988). */
describe('a long paste', () => {
  it('keeps its preview one block even with backticks in it', () => {
    expect(fenceFor('no ticks')).toBe('```');
    expect(fenceFor('```js\nx\n```')).toBe('````');
    const words = pastedInline('```js\nconsole.log(1)\n```');
    expect(words.startsWith('Pasted text:\n````text\n')).toBe(true);
    expect(words.endsWith('\n````')).toBe(true);
  });
});

describe('a long paste kept by Beluga', () => {
  let dir: string;
  let ws: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-paste-')));
    ws = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-paste-ws-')));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(ws, { recursive: true, force: true });
  });

  it('is saved as a text file and copied into the chat’s scratch folder when it goes', async () => {
    const text = `${lines(300)}\nünïcödé`;
    const saved = await savePastedText(text, path.join(dir, 'pastes'));
    expect(saved.kind).toBe('file');
    expect(saved.image).toBe(false);
    expect(saved.name).toMatch(/^pasted-.+\.txt$/);
    expect(saved.size).toBe(Buffer.byteLength(text, 'utf8'));
    expect(readFileSync(saved.path, 'utf8')).toBe(text);

    const message = `Summarize this\n\n${pastedWords(text, saved.path)}`;
    expect(sentFiles(message, 'me', dir).map((f) => f.src)).toEqual([saved.path]);
    const prompt = withSentFiles(message, 'me', ws, '.beluga/scratch/sent', dir);
    expect(prompt).toContain(`.beluga/scratch/sent/${saved.name}`);
    expect(readFileSync(path.join(ws, '.beluga/scratch/sent', saved.name), 'utf8')).toBe(text);
  });

  it('refuses one too long to keep', async () => {
    await expect(savePastedText('x'.repeat(CORE_MAX + 1), dir)).rejects.toThrow(/too long/);
  });
});
