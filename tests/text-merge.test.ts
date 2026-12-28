import { describe, expect, it } from 'vitest';
import { mergeThree, unifiedDiff } from '../src/shared/text-merge.js';

const body = (diff: string): string[] => diff.split('\n').filter((l) => /^[ +-@\\]/.test(l) && !/^(---|\+\+\+) /.test(l));

describe('unifiedDiff', () => {
  it('a changed line, with its context', () => {
    expect(body(unifiedDiff('m.txt', 'l1\nl2\nl3\n', 'l1\nTASK\nl3\n'))).toEqual(['@@ -1,3 +1,3 @@', ' l1', '-l2', '+TASK', ' l3']);
  });
});

describe('mergeThree', () => {
  const labels = { ours: 'task', theirs: '/main' };
  it('takes each side’s change where only one side changed', () => {
    expect(mergeThree('a\nb\nc\nd\ne\n', 'a\nB\nc\nd\ne\n', 'a\nb\nc\nd\nE\n', labels)).toEqual({ text: 'a\nB\nc\nd\nE\n', conflicts: 0 });
  });
  it('marks a line both sides changed, keeping CRLF', () => {
    const out = mergeThree('l1\r\nl2\r\nl3\r\n', 'l1\r\nTASK\r\nl3\r\n', 'l1\r\nMAIN\r\nl3\r\n', labels);
    expect(out.conflicts).toBe(1);
    expect(out.text).toBe('l1\r\n<<<<<<< task\r\nTASK\r\n=======\r\nMAIN\r\n>>>>>>> /main\r\nl3\r\n');
  });
  it('the same change on both sides is no conflict; additions at the end merge', () => {
    expect(mergeThree('a\n', 'a\nx\n', 'a\nx\n', labels)).toEqual({ text: 'a\nx\n', conflicts: 0 });
    expect(mergeThree('a\nb\n', 'z\na\nb\n', 'a\nb\ny\n', labels)).toEqual({ text: 'z\na\nb\ny\n', conflicts: 0 });
  });
});
