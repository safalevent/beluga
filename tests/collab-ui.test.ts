import { describe, expect, it } from 'vitest';
import { cleanName, slugify } from '../src/agent/namer.js';
import { cleanQuestion } from '../src/core/questions.js';

describe('worktree names', () => {
  it('cleans what the model says and falls back to the task words', () => {
    expect(cleanName('fix-login-redirect')).toBe('fix-login-redirect');
    expect(cleanName('`Add Stripe Webhooks`\nbecause…')).toBe('add-stripe-webhooks');
    expect(cleanName('!!')).toBeUndefined();
    expect(slugify('Please add a dark mode toggle to the settings page')).toBe('add-dark-mode-toggle');
    expect(slugify('???')).toMatch(/^task-/);
    expect(slugify('Ağaç şekli çöl dosyasını düzelt')).toBe('agac-sekli-col-dosyasini');
  });
});

describe("Claude's question card", () => {
  it('strips terminal control sequences from questions friends send', () => {
    const q = cleanQuestion({ kind: 'question', questions: [{ question: 'Q\u001b]0;x\u0007?', header: '\u009bH', multiSelect: false, options: [{ label: 'A\u001b[2J', description: '' }] }] });
    expect(JSON.stringify(q)).not.toMatch(/[\u001b\u0007\u009b]/);
    expect(cleanQuestion({ kind: 'plan', plan: 'ok\u001bc' })).toEqual({ kind: 'plan', plan: 'okc' });
  });
});
