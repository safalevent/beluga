import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual';

/**
 * Keeping what you read in place while rows around it change size (BLG-1394). WebKit has no CSS
 * scroll anchoring, and the virtualizer only made up for a row that changed while it was wholly
 * above the view, and never while you scrolled up: a tall answer drawn again (its code blocks,
 * pictures, a diagram) grew around what you were reading and the view jumped.
 *
 * Two parts. A row wholly above the view (or measured for the first time above its top) moves
 * the view by all it grew: `adjustAbove`. The row at the top of the view is the one you're
 * reading: only what grew in it above the line you're on counts, so the block there is
 * remembered with its place in its row (`anchorIn`), and `holdAnchor` makes up for any change.
 * The place is taken inside the row, so a row the virtualizer hasn't placed yet can't mislead it.
 */

export interface ScrollAnchor {
  readonly node: Element;
  readonly row: Element;
  /** The node's top, from its row's top. */
  readonly offset: number;
}

/** A virtualizer row grew or shrank: should the view move with it? */
export function adjustAbove(item: VirtualItem, _delta: number, v: Virtualizer<HTMLDivElement, Element>): boolean {
  const top = v.scrollOffset ?? 0;
  const first = !v.itemSizeCache.has(item.key);
  return item.end <= top || (first && item.start < top);
}

/** A block that keeps its own shape: a graph's card, not a node React Flow moves inside it. */
const BLOCKS = 'figure, pre, img, video, table, blockquote, p, li, h1, h2, h3, h4, h5, h6';

/** A little below the top edge: the line you're reading, not the half-hidden one above it. */
const READ_AT = 24;

const offsetIn = (node: Element, row: Element): number => node.getBoundingClientRect().top - row.getBoundingClientRect().top;

/** What you're reading at the top of `box`'s view now. */
export function anchorIn(box: HTMLElement): ScrollAnchor | undefined {
  const r = box.getBoundingClientRect();
  if (!r.height) return undefined;
  const y = r.top + Math.min(READ_AT, r.height / 2);
  const hit = box.ownerDocument.elementFromPoint(r.left + r.width / 2, y);
  const start = hit && box.contains(hit) && hit !== box ? (hit.closest('figure') ?? hit.closest(BLOCKS) ?? hit) : firstInView(box.querySelectorAll('[data-index]'), y);
  const node = start ? blockAt(start, y) : undefined;
  const row = node?.closest('[data-index]');
  return node && row && box.contains(row) ? { node, row, offset: offsetIn(node, row) } : undefined;
}

/**
 * Between paragraphs (or over a card's padding) the point lands on a whole answer, whose top
 * doesn't move when something inside it grows: down to the first block in it still in view.
 */
function blockAt(from: Element, y: number): Element {
  let node = from;
  while (!node.matches(BLOCKS)) {
    const next = firstInView(node.children, y);
    if (!next) break;
    node = next;
  }
  return node;
}

function firstInView(nodes: Iterable<Element>, y: number): Element | undefined {
  for (const n of nodes) {
    const b = n.getBoundingClientRect();
    if (b.height && b.bottom > y) return n;
  }
  return undefined;
}

/** Something above the anchor in its row grew or shrank: scroll by as much. The anchor as it is now. */
export function holdAnchor(box: HTMLElement, anchor: ScrollAnchor | undefined): ScrollAnchor | undefined {
  if (!anchor?.row.isConnected || !anchor.row.contains(anchor.node)) return undefined;
  const offset = offsetIn(anchor.node, anchor.row);
  const moved = offset - anchor.offset;
  if (Math.abs(moved) < 1) return anchor;
  box.scrollTop += moved;
  return { ...anchor, offset };
}

/** Close enough to the bottom to count as there. */
const BOTTOM_PX = 48;

export interface ScrollPlace {
  readonly top: number;
  readonly height: number;
  readonly client: number;
}

export const placeOf = (el: HTMLElement): ScrollPlace => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight });

export const isAtBottom = (p: ScrollPlace): boolean => p.height - p.top - p.client < BOTTOM_PX;

/**
 * Whether the list still follows its bottom after it scrolled. Wheel and keys say it was you
 * (`byYou`). Dragging the scrollbar and middle-click scrolling send nothing while they go on: they
 * show as a move up in a list whose size stayed the same. A move that came with a change of size
 * is the list's own (a tall row measured, a graph laid out) and keeps following.
 */
export function followsBottom(was: boolean, before: ScrollPlace, now: ScrollPlace, byYou: boolean): boolean {
  if (isAtBottom(now)) return true;
  if (!was || byYou) return false;
  return !(now.top < before.top && now.height === before.height && now.client === before.client);
}
