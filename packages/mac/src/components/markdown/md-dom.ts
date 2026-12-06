import { anchorIds } from './md-paths.js';
import { reducedMotion } from './use-doc-theme.js';

/** Marks the element a document scrolls in (the focus view's page, the panel's preview). */
export const SCROLL_ROOT = 'data-reader-scroll';

/** The element that scrolls `el`: the page it's read in, else the nearest one that scrolls. */
export function scrollParent(el: HTMLElement): HTMLElement | undefined {
  const marked = el.closest<HTMLElement>(`[${SCROLL_ROOT}]`);
  if (marked) return marked;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if ((overflowY === 'auto' || overflowY === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return undefined;
}

/**
 * Bring `el` to the top of the page that scrolls it (a little below the edge). Only that page
 * moves: scrollIntoView would also nudge the window's own clipped containers.
 */
export function scrollToElement(el: HTMLElement, opts: { smooth?: boolean; offset?: number } = {}): void {
  const root = scrollParent(el);
  if (!root) return;
  const top = root.scrollTop + el.getBoundingClientRect().top - root.getBoundingClientRect().top - (opts.offset ?? 16);
  root.scrollTo({ top: Math.max(0, top), behavior: opts.smooth && !reducedMotion() ? 'smooth' : 'auto' });
}

/** The heading or footnote a `#hash` names in this document, if it has one. */
export function findAnchor(article: HTMLElement, hash: string): HTMLElement | undefined {
  for (const id of anchorIds(hash)) {
    const el = article.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
    if (el) return el;
  }
  return undefined;
}

/** Text Find shouldn't look in: drawn diagrams, KaTeX's hidden MathML, decorations, the outline. */
const SKIP = 'svg, .katex-mathml, [aria-hidden="true"], button, nav, textarea';

/**
 * Marks drawn text Find does look in although it's hidden from a screen reader: the editor's
 * colored lines. Its text box holds the same words, but what a text box holds is never drawn as
 * text of the page, so a match in it has no place to mark or scroll to.
 */
export const FIND_IN = 'data-find-in';

/**
 * Every place `query` appears in the text under `root` (case-insensitive), also across the
 * pieces a line is drawn in (a colored token, a bold word).
 */
export function rangesIn(root: HTMLElement, query: string): Range[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const nodes: Text[] = [];
  const starts: number[] = [];
  let all = '';
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const skipped = n.parentElement?.closest(SKIP);
      return skipped && !skipped.hasAttribute(FIND_IN) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    nodes.push(n as Text);
    starts.push(all.length);
    all += (n.nodeValue ?? '').toLowerCase();
  }
  // The text node a position in `all` falls in (binary search over where each starts).
  const locate = (pos: number, end: boolean): [Text, number] => {
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! < pos || (!end && starts[mid] === pos)) lo = mid;
      else hi = mid - 1;
    }
    return [nodes[lo]!, pos - starts[lo]!];
  };
  const out: Range[] = [];
  for (let at = all.indexOf(q); at >= 0; at = all.indexOf(q, at + q.length)) {
    const r = document.createRange();
    r.setStart(...locate(at, false));
    r.setEnd(...locate(at + q.length, true));
    out.push(r);
  }
  return out;
}

/** The first of `ranges` (in the order of the page) that `passes`, when every one after it does too. */
function firstThat(ranges: readonly Range[], passes: (r: Range) => boolean): number {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (passes(ranges[mid]!)) hi = mid;
    else lo = mid + 1;
  }
  return lo < ranges.length ? lo : 0;
}

/**
 * Where a new search starts: at the match you were on (typing more of the word stays there), else
 * at the first one from the top of what's in view, and around to the file's first after the last.
 */
export function startAt(ranges: readonly Range[], was: Range | undefined, within: HTMLElement): number {
  if (was?.startContainer.isConnected) return firstThat(ranges, (r) => r.compareBoundaryPoints(Range.START_TO_START, was) >= 0);
  const root = scrollParent(within);
  if (!root) return 0;
  const top = root.getBoundingClientRect().top;
  return firstThat(ranges, (r) => r.getBoundingClientRect().bottom > top);
}
