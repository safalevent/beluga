import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rangesIn } from '../packages/mac/src/components/markdown/md-dom.js';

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

describe('Find in a file', () => {
  it('finds a word across the pieces a line is drawn in, whatever its case', () => {
    const root = el('div', {}, el('span', {}, 'a TO'), el('span', {}, 'do and a '), 'todo');
    expect(find(root, 'todo').map(String)).toEqual(['TOdo', 'todo']);
    expect(find(root, '')).toEqual([]);
  });
});
