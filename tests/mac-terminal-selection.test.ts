import { describe, expect, it } from 'vitest';
import { PEEK_LINES, agentInput, cleanTerminalText, listenForSnippets, peekOf, putSnippet, selectionBox, setAgentInput, snippetLabel, snippetWords, takeSnippets, terminalBlock } from '../packages/mac/src/lib/terminal-selection.js';

const screen = { box: { left: 100, top: 50, right: 900, bottom: 450 }, cols: 80, rows: 20, viewportY: 100 };

describe('selectionBox', () => {
  it('covers the selected rows on screen', () => {
    const box = selectionBox({ start: { x: 3, y: 102 }, end: { x: 10, y: 104 } }, screen);
    expect(box).toEqual({ left: 100, right: 900, top: 90, bottom: 150 });
  });

  it('is one row tall for a word', () => {
    const box = selectionBox({ start: { x: 0, y: 100 }, end: { x: 5, y: 100 } }, screen);
    expect(box.bottom - box.top).toBe(20);
  });

  it('stays inside the terminal when the selection runs off screen', () => {
    const box = selectionBox({ start: { x: 0, y: 40 }, end: { x: 5, y: 500 } }, screen);
    expect(box.top).toBe(50);
    expect(box.bottom).toBe(450);
  });
});

describe('terminalBlock', () => {
  it('fences the text and keeps its spacing', () => {
    expect(terminalBlock('  a   b\nc')).toBe('```\n  a   b\nc\n```');
  });

  it('drops padding at line ends and blank lines around it', () => {
    expect(terminalBlock('\n\nerror: x    \r\n  at y   \n\n')).toBe('```\nerror: x\n  at y\n```');
  });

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

describe('agent terminal paste target', () => {
  it('only removes its own', () => {
    const first = (): void => undefined;
    const second = (): void => undefined;
    const dropFirst = setAgentInput('ws1', first);
    setAgentInput('ws1', second);
    dropFirst();
    expect(agentInput('ws1')).toBe(second);
  });
});

describe('terminal chips', () => {
  it('say how many lines they hold', () => {
    expect(snippetLabel('a')).toBe('Terminal · 1 line');
    expect(snippetLabel('a\nb\nc')).toBe('Terminal · 3 lines');
  });

  it('go with the message as a code block, never cut', () => {
    const long = 'x'.repeat(5000);
    expect(snippetWords(`  ${long}`)).toBe(`From the terminal:\n\`\`\`\n  ${long}\n\`\`\``);
  });

  it('are tidied before they wait', () => {
    expect(cleanTerminalText('\n  a  \r\nb   \n\n')).toBe('  a\nb');
  });
});

describe('peekOf', () => {
  it('shows a short text whole', () => {
    expect(peekOf('a\nb')).toEqual({ shown: 'a\nb', moreLines: 0 });
  });

  it('cuts a long text and says how many lines it leaves out', () => {
    const text = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\n');
    const peek = peekOf(text);
    expect(peek.shown.split('\n')).toHaveLength(PEEK_LINES);
    expect(peek.moreLines).toBe(1000 - PEEK_LINES);
  });

  it('cuts one huge line too', () => {
    const peek = peekOf('y'.repeat(1_000_000));
    expect(peek.shown.length).toBeLessThanOrEqual(20_000);
    expect(peek.moreLines).toBe(1);
  });
});

describe('snippets on their way to the box', () => {
  it('wait until a box on screen takes them', () => {
    putSnippet('\n  first  \n');
    expect(takeSnippets(() => false)).toEqual([]);
    expect(takeSnippets(() => true)).toEqual(['  first']);
    expect(takeSnippets(() => true)).toEqual([]);
  });

  it('go to a listening box at once', () => {
    const got: string[] = [];
    const stop = listenForSnippets(() => {
      const taken = takeSnippets(() => true);
      got.push(...taken);
      return taken.length > 0;
    });
    putSnippet('second');
    stop();
    expect(got).toEqual(['second']);
  });

  it('skip an empty selection', () => {
    putSnippet('  \n ');
    expect(takeSnippets(() => true)).toEqual([]);
  });
});
