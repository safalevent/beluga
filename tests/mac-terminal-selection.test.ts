import { describe, expect, it } from 'vitest';
import { putSnippet, snippetWords, takeSnippets, terminalBlock } from '../packages/mac/src/lib/terminal-selection.js';

describe('terminalBlock', () => {
  it('uses a longer fence when the text has backticks', () => {
    expect(terminalBlock('see ```js')).toBe('````\nsee ```js\n````');
  });

  it('keeps the end of a long selection', () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n');
    const block = terminalBlock(lines);
    expect(block.length).toBeLessThan(4100);
    expect(block).toContain('line 1999');
    expect(block).not.toContain('line 0\n');
    expect(block.startsWith('```\n…\n')).toBe(true);
  });
});

describe('terminal chips', () => {
  it('go with the message as a code block, never cut', () => {
    const long = 'x'.repeat(5000);
    expect(snippetWords(`  ${long}`)).toBe(`From the terminal:\n\`\`\`\n  ${long}\n\`\`\``);
  });
});

describe('snippets on their way to the box', () => {
  it('wait until a box on screen takes them', () => {
    putSnippet('\n  first  \n');
    expect(takeSnippets(() => false)).toEqual([]);
    expect(takeSnippets(() => true)).toEqual(['  first']);
    expect(takeSnippets(() => true)).toEqual([]);
  });
});
