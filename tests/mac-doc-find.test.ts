import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIND_IN, SCROLL_ROOT, rangesIn, startAt } from '../packages/mac/src/components/markdown/md-dom.js';

/**
 * Find in a file (⌘F in the reader): what it looks in, and which match a search starts on. The
 * page is a small stand-in for the DOM (elements, text, a tree walker and ranges), enough for
 * md-dom.ts.
 */

interface FakeText {
  readonly kind: 'text';
  nodeValue: string;
  parentElement: FakeEl | null;
  readonly isConnected: boolean;
  /** Where the text is drawn (its top edge), for the ranges in it. */
  top: number;
}

class FakeEl {
  readonly kind = 'el';
  parentElement: FakeEl | null = null;
  readonly children: (FakeEl | FakeText)[] = [];
  constructor(
    readonly tag: string,
    readonly attrs: Record<string, string> = {},
    readonly top = 0,
  ) {}
  hasAttribute(name: string): boolean {
    return name in this.attrs;
  }
  /** Only the selectors md-dom.ts uses: a list of tags and [attr] / [attr="value"]. */
  private matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const one = part.trim();
      const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(one);
      if (attr) return attr[1]! in this.attrs && (attr[2] === undefined || this.attrs[attr[1]!] === attr[2]);
      return one === this.tag;
    });
  }
  closest(selector: string): FakeEl | null {
    for (let el: FakeEl | null = this; el; el = el.parentElement) if (el.matches(selector)) return el;
    return null;
  }
  getBoundingClientRect(): { top: number; bottom: number } {
    return { top: this.top, bottom: this.top + 600 };
  }
}

function el(tag: string, attrs: Record<string, string>, ...children: (FakeEl | string)[]): FakeEl {
  const node = new FakeEl(tag, attrs);
  for (const child of children) {
    const c: FakeEl | FakeText = typeof child === 'string' ? { kind: 'text', nodeValue: child, parentElement: node, isConnected: true, top: 0 } : child;
    c.parentElement = node;
    node.children.push(c);
  }
  return node;
}

const textsUnder = (node: FakeEl): FakeText[] => node.children.flatMap((c) => (c.kind === 'text' ? [c] : textsUnder(c)));

class FakeRange {
  static readonly START_TO_START = 0;
  start: [FakeText, number] = [undefined as never, 0];
  end: [FakeText, number] = [undefined as never, 0];
  constructor(private readonly order: FakeText[]) {}
  setStart(node: FakeText, offset: number): void {
    this.start = [node, offset];
  }
  setEnd(node: FakeText, offset: number): void {
    this.end = [node, offset];
  }
  get startContainer(): FakeText {
    return this.start[0];
  }
  compareBoundaryPoints(_how: number, other: FakeRange): number {
    return this.order.indexOf(this.start[0]) - other.order.indexOf(other.start[0]) || this.start[1] - other.start[1];
  }
  getBoundingClientRect(): { top: number; bottom: number } {
    return { top: this.start[0].top, bottom: this.start[0].top + 19 };
  }
  /** The words the range covers. */
  toString(): string {
    const [from, to] = [this.order.indexOf(this.start[0]), this.order.indexOf(this.end[0])];
    return this.order
      .slice(from, to + 1)
      .map((t, i, all) => t.nodeValue.slice(i === 0 ? this.start[1] : 0, i === all.length - 1 ? this.end[1] : undefined))
      .join('');
  }
}

let page: FakeText[] = [];

beforeEach(() => {
  vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 });
  vi.stubGlobal('Range', FakeRange);
  vi.stubGlobal('document', {
    createTreeWalker: (root: FakeEl, _show: number, filter: { acceptNode: (n: FakeText) => number }) => {
      page = textsUnder(root);
      const left = page.filter((t) => filter.acceptNode(t) === 1);
      return { nextNode: () => left.shift() ?? null };
    },
    createRange: () => new FakeRange(page),
  });
});
afterEach(() => vi.unstubAllGlobals());

const find = (root: FakeEl, query: string): FakeRange[] => rangesIn(root as unknown as HTMLElement, query) as unknown as FakeRange[];

/** The editor as FileEditor.tsx draws it: its colored lines (hidden from a screen reader), under a text box. */
const editor = (lines: (FakeEl | string)[], draft: string): FakeEl =>
  el('div', { [SCROLL_ROOT]: '' }, el('pre', { 'aria-hidden': 'true', [FIND_IN]: '' }, el('code', {}, ...lines)), el('textarea', {}, draft));

const line = (n: number, ...pieces: (FakeEl | string)[]): FakeEl => el('span', {}, el('span', { 'aria-hidden': 'true', 'data-n': String(n) }, String(n)), el('span', {}, ...pieces));

describe('Find in a file', () => {
  it('finds a word across the pieces a line is drawn in, whatever its case', () => {
    const root = el('div', {}, el('span', {}, 'a TO'), el('span', {}, 'do and a '), 'todo');
    expect(find(root, 'todo').map(String)).toEqual(['TOdo', 'todo']);
    expect(find(root, '')).toEqual([]);
  });

  it('leaves out what isn’t the file’s text: decorations, buttons, drawn diagrams', () => {
    const root = el('div', {}, el('span', { 'aria-hidden': 'true' }, 'todo'), el('button', {}, 'todo'), el('svg', {}, 'todo'), el('p', {}, 'one todo'));
    expect(find(root, 'todo')).toHaveLength(1);
  });

  it('in the editor, marks the drawn lines and never the text box (which draws no text of the page)', () => {
    const root = editor([line(1, '// ', el('span', {}, 'TODO'), ' first'), line(2, 'done'), line(3, 'todo 3')], '// TODO first\ndone\ntodo 3');
    const found = find(root, 'todo');
    expect(found.map(String)).toEqual(['TODO', 'todo']);
    // Every match is in a line that's drawn, so it can be marked and scrolled to.
    for (const r of found) expect(r.startContainer.parentElement?.closest('textarea')).toBeNull();
    // The line numbers stay out of it.
    expect(find(root, '3')).toHaveLength(1);
  });

  it('the editor draws its lines as text Find looks in', () => {
    const source = readFileSync(new URL('../packages/mac/src/views/reader/FileEditor.tsx', import.meta.url), 'utf8');
    expect(source).toMatch(/<pre[^>]*aria-hidden="true"[^>]*\[FIND_IN\]/);
  });
});

describe('where a search starts', () => {
  /** Ten lines 100px apart, a match in each, in a page scrolled so its top edge is at `viewTop`. */
  const tenLines = (): { root: FakeEl; found: FakeRange[] } => {
    const root = el('div', { [SCROLL_ROOT]: '' }, ...Array.from({ length: 10 }, (_v, i) => el('p', {}, `todo ${i}`)));
    textsUnder(root).forEach((t, i) => (t.top = i * 100 - 450));
    return { root, found: find(root, 'todo') };
  };
  const start = (found: FakeRange[], was: FakeRange | undefined, root: FakeEl): number => startAt(found as unknown as Range[], was as unknown as Range | undefined, root as unknown as HTMLElement);

  it('on the first match from the top of what’s in view, not the file’s first', () => {
    const { root, found } = tenLines();
    // Lines 0 to 4 are above the page's top edge (0); line 5 is the first in view.
    expect(start(found, undefined, root)).toBe(5);
  });

  it('on the file’s first match when none is left below', () => {
    const { root, found } = tenLines();
    for (const t of textsUnder(root)) t.top -= 2000;
    expect(start(found, undefined, root)).toBe(0);
  });

  it('stays on the match you were on while you type more of the word', () => {
    const { root, found } = tenLines();
    const longer = find(root, 'todo ');
    expect(start(longer, found[7], root)).toBe(7);
    // The match you were on no longer matches: the next one after it.
    const fewer = find(root, 'todo 9');
    expect(start(fewer, found[7], root)).toBe(0);
    expect(String(fewer[0])).toBe('todo 9');
  });
});
