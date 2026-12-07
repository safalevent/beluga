import { describe, expect, it } from 'vitest';
import { taskAsMarkdown } from '../src/core/board/task-copy.js';
import { taskLink, taskLinkOf } from '../src/shared/task-link.js';

describe('task links', () => {
  it('makes and reads beluga://task/ links', () => {
    expect(taskLink('blg-12')).toBe('beluga://task/BLG-12');
    expect(taskLinkOf('beluga://task/BLG-12')).toBe('BLG-12');
    expect(taskLinkOf('beluga://task/blg-12/')).toBe('BLG-12');
  });

  it('refuses what is not a task key', () => {
    expect(taskLink('not a key')).toBeUndefined();
    expect(taskLinkOf('beluga://task/../etc')).toBeUndefined();
    expect(taskLinkOf('beluga://chat/x/y')).toBeUndefined();
    expect(taskLinkOf('https://example.com/task/BLG-1')).toBeUndefined();
  });
});

describe('taskAsMarkdown', () => {
  const base = { key: 'BLG-7', title: 'Copy tasks', status: 'in_progress', priority: 'high', labels: [] as string[], brief: {} } as const;

  it('holds the title, the facts, the link and every brief section with words', () => {
    const text = taskAsMarkdown({
      ...base,
      labels: ['feature'],
      estimate: 2,
      brief: { goal: 'Copy a whole task.', acceptance: '- [ ] It copies', questions: '  ' },
      pr: { number: 9, url: 'https://github.com/o/r/pull/9', state: 'OPEN', title: 'Copy', draft: false, checks: 'none' },
    });
    expect(text.startsWith('# BLG-7: Copy tasks\n')).toBe(true);
    expect(text).toContain('- **Status:** In Progress');
    expect(text).toContain('- **Priority:** High');
    expect(text).toContain('- **Labels:** feature');
    expect(text).toContain('- **Estimate:** 2 points');
    expect(text).toContain('- **Link:** beluga://task/BLG-7');
    expect(text).toContain('- **Pull request:** [#9 Copy](https://github.com/o/r/pull/9)');
    expect(text).toContain('## Goal\n\nCopy a whole task.');
    expect(text).toContain('## Acceptance criteria\n\n- [ ] It copies');
    expect(text).not.toContain('Open questions');
  });

  it('leaves out what a bare task does not have', () => {
    const text = taskAsMarkdown(base);
    expect(text).not.toContain('Labels');
    expect(text).not.toContain('Pull request');
    expect(text).not.toContain('##');
  });
});
