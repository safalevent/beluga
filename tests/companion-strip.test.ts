import { describe, expect, it } from 'vitest';
import { ProseView } from '../src/companion/protocol.js';
import { humanizeDoing, plainLine, stripCode } from '../src/companion/strip.js';

describe('stripCode', () => {
  it('takes fenced blocks out, leaving a marker with the language and line count', () => {
    const md = ['Here is the fix:', '', '```ts', 'const a = 1;', 'const b = 2;', '```', '', 'And a shell line:', '~~~', 'npm test', '~~~', 'Done, `store.ts` is fine.'].join('\n');
    const out = stripCode(md);
    expect(out.text).toBe(['Here is the fix:', '', '[[code:0]]', '', 'And a shell line:', '[[code:1]]', 'Done, `store.ts` is fine.'].join('\n'));
    expect(out.code).toEqual([{ lang: 'ts', lines: 2 }, { lines: 1 }]);
    expect(ProseView.parse(out)).toEqual(out);
  });

  it('handles longer fences, nested backticks and an unclosed block', () => {
    const md = ['````md', '```js', 'x()', '```', '````', 'after', '```python', 'print(1)', 'print(2)'].join('\n');
    const out = stripCode(md);
    expect(out.text).toBe('[[code:0]]\nafter\n[[code:1]]');
    expect(out.code).toEqual([{ lang: 'md', lines: 3 }, { lang: 'python', lines: 2 }]);
  });

  it('leaves prose without code alone', () => {
    expect(stripCode('All **24 tests** pass.')).toEqual({ text: 'All **24 tests** pass.', code: [] });
  });

  it('makes one plain line for summaries', () => {
    expect(plainLine('## Plan\n\nRun it:\n```sh\nnpm test\n```\n**done**')).toBe('Plan Run it: (code) done');
    expect(plainLine('x'.repeat(400), 10)).toBe(`${'x'.repeat(9)}…`);
  });
});

describe('humanizeDoing', () => {
  it("puts Claude Code's words for an agent's step in the phone's, never a command line or a path", () => {
    expect(humanizeDoing('Reading src/core/store.ts')).toEqual({ text: 'Reading store.ts', tool: 'read' });
    expect(humanizeDoing('Editing packages/companion/app/ask.tsx')).toEqual({ text: 'Editing ask.tsx', tool: 'edit' });
    expect(humanizeDoing('Running npm test -- --run --reporter=dot')).toEqual({ text: 'Running the tests', tool: 'test' });
    expect(humanizeDoing('Running rm -rf dist && ./scripts/deploy.sh --prod')).toEqual({ text: 'Running rm', tool: 'run' });
    expect(humanizeDoing('Searching for retry in src/core')).toEqual({ text: 'Searching for retry', tool: 'search' });
    expect(humanizeDoing('Fetching https://example.com/private/path?token=x')).toEqual({ text: 'Reading a page on example.com', tool: 'web' });
    expect(humanizeDoing('Agent: Fix the sidebar')).toEqual({ text: 'Starting a sub-agent: Fix the sidebar', tool: 'agent' });
    expect(humanizeDoing('Run the unit tests')).toEqual({ text: 'Run the unit tests', tool: 'test' });
  });

  it('keeps the words of a linked chat picture, not the link the phone cannot open', () => {
    expect(stripCode('the error [📎 image 1 (png, 6K)](klaud-attachment:F5W6TU1pJG/checkout-error.png) on staging').text).toBe('the error 📎 image 1 (png, 6K) on staging');
  });
});
