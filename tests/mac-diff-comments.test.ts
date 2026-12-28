import { describe, expect, it } from 'vitest';
import { parseDiff } from '../src/shared/diff-lines.js';
import { addComment, commentText, makeComment, removeComment, subscribeComments, takeComments, waitingComments } from '../packages/mac/src/views/diff-comments.js';

const diff = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,4 +10,4 @@',
  ' const a = 1;',
  '-const b = 2;',
  '-const c = 3;',
  '+const b = 20;',
  ' const d = 4;',
  ' const e = 5;',
].join('\n');
const lines = parseDiff(diff);
// 0 hunk · 1 ctx 10/10 · 2 del 11 · 3 del 12 · 4 add 11 · 5 ctx 13/12 · 6 ctx 14/13

const make = (a: number, b: number, text = 'note') => makeComment('src/a.ts', lines, a, b, text)!;

describe('a comment on a diff', () => {
  it('uses a longer fence when the code holds one', () => {
    const fenced = parseDiff('@@ -1,1 +1,1 @@\n-a\n+```js');
    const text = commentText(makeComment('README.md', fenced, 0, 2, 'ok')!);
    expect(text).toContain('\n````diff\n');
    expect(text).toContain('\n````\nok');
  });
});

describe('comments waiting above a message box', () => {
  it('wait per box, go when the message is taken, and come back if it could not go', () => {
    const seen: number[] = [];
    const stop = subscribeComments(() => seen.push(waitingComments('ws:a').length));
    const one = make(4, 4, 'one');
    const two = make(1, 1, 'two');
    addComment('ws:a', one);
    addComment('ws:a', two);
    expect(waitingComments('ws:b')).toEqual([]);
    removeComment('ws:a', one.id);
    expect(waitingComments('ws:a')).toEqual([two]);
    const taken = takeComments('ws:a');
    expect(taken.comments).toEqual([two]);
    expect(waitingComments('ws:a')).toEqual([]);
    taken.putBack();
    expect(waitingComments('ws:a')).toEqual([two]);
    takeComments('ws:a');
    stop();
    expect(seen).toEqual([1, 2, 1, 0, 1, 0]);
  });
});
