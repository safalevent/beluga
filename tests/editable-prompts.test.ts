import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { editablePrompt, fillPrompt } from '../src/shared/editable-prompts.js';
import { builtInFile, ensurePromptFile, promptFile, promptStates, promptText, resetPrompt, showBuiltIn } from '../src/workspaces/prompts.js';

describe('fillPrompt', () => {
  it('fills in one pass, keeps unknown names and drops a paragraph that was only empty placeholders', () => {
    expect(fillPrompt('a {{x}} {{y}}', { x: '{{y}}' })).toBe('a {{y}} {{y}}');
    expect(fillPrompt('Top\n\n{{output}}\n\nEnd', { output: '' })).toBe('Top\n\nEnd');
    expect(fillPrompt('Top\n\n{{output}}\n\nEnd', { output: 'log\n\nmore' })).toBe('Top\n\nlog\n\nmore\n\nEnd');
  });
});

describe('editable prompts on disk', () => {
  let home: string;
  const prev = process.env.BELUGA_HOME;
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'beluga-prompts-'));
    process.env.BELUGA_HOME = home;
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    if (prev === undefined) delete process.env.BELUGA_HOME;
    else process.env.BELUGA_HOME = prev;
  });

  const state = (id: string) => promptStates().find((p) => p.id === id);

  it('uses your copy, filled in, and Reset brings the built-in text back', () => {
    ensurePromptFile('fix-checks');
    expect(state('fix-checks')).toEqual({ id: 'fix-checks', custom: false, stale: false });
    writeFileSync(promptFile('fix-checks'), 'Mine for #{{number}} <!-- a note -->\n');
    expect(promptText('fix-checks', { number: '7' })).toBe('Mine for #7');
    expect(state('fix-checks')).toEqual({ id: 'fix-checks', custom: true, stale: false });
    resetPrompt('fix-checks');
    expect(existsSync(promptFile('fix-checks'))).toBe(false);
    expect(promptText('fix-checks', { number: '7', url: 'u' })).toContain('gh pr checks 7');
  });

  it('marks a copy stale when its built-in text changed, until you open it beside the new one', () => {
    ensurePromptFile('catch-up');
    writeFileSync(promptFile('catch-up'), 'Mine\n');
    writeFileSync(path.join(home, 'prompts', '.built-in.json'), '{"catch-up":"an-older-text"}\n');
    expect(state('catch-up')?.stale).toBe(true);
    showBuiltIn('catch-up');
    expect(readFileSync(builtInFile('catch-up'), 'utf8')).toBe(`${editablePrompt('catch-up').text}\n`);
    expect(state('catch-up')?.stale).toBe(false);
  });
});
