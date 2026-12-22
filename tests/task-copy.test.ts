import { describe, expect, it } from 'vitest';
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
