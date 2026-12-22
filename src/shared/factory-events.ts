import type { FactoryItem, FactoryView } from './factory.js';

/**
 * The factory's changes as small events (BLG-1640): what a member's one link to a factory carries
 * after its first snapshot. An item added, changed or gone; any other part of the view that changed
 * (members and their presence, access asks, the queue, runners…) as that part whole. Each batch has
 * a version; the member applies it to the view it has, and asks for a snapshot only on a gap.
 * Browser-safe: the phone and the Mac read the same shapes.
 */

export type FactoryEvent =
  /** A part of the view other than its items, set to this (presence is `members`, the queue `queue`…). */
  | { readonly k: 'set'; readonly key: string; readonly value: unknown }
  /** A part of the view that is gone now. */
  | { readonly k: 'unset'; readonly key: string }
  /** An item added or changed (its access, owner, title, running…). */
  | { readonly k: 'item'; readonly item: FactoryItem }
  /** An item gone (deleted, archived, or made Private to you). */
  | { readonly k: 'item_drop'; readonly ref: string };

/** A factory's batch of events on one member's link: `v` is one more than the batch or snapshot before it. */
export interface FactoryEvents {
  readonly v: number;
  readonly events: readonly FactoryEvent[];
}

/** An item's key in a view: its kind and id. */
export const itemRef = (item: Pick<FactoryItem, 'item'>): string => `${item.item.kind}:${item.item.id}`;

/** How much the factory's load must move before members hear of it (it moves all the time). */
const LOAD_STEP = 0.1;

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** What changed from `prev` to `next`, as events; [] when nothing a member would see did. */
export function diffView(prev: FactoryView, next: FactoryView): FactoryEvent[] {
  const out: FactoryEvent[] = [];
  const before = prev as unknown as Record<string, unknown>;
  const after = next as unknown as Record<string, unknown>;
  for (const key of Object.keys(after)) {
    if (key === 'items') continue;
    if (key === 'load' && Math.abs((next.load ?? 0) - (prev.load ?? 0)) < LOAD_STEP) continue;
    if (!same(before[key], after[key])) out.push({ k: 'set', key, value: after[key] });
  }
  for (const key of Object.keys(before)) if (key !== 'items' && !(key in after)) out.push({ k: 'unset', key });
  const was = new Map(prev.items.map((i) => [itemRef(i), i]));
  const now = new Set<string>();
  for (const item of next.items) {
    const ref = itemRef(item);
    now.add(ref);
    if (!same(was.get(ref), item)) out.push({ k: 'item', item });
  }
  for (const ref of was.keys()) if (!now.has(ref)) out.push({ k: 'item_drop', ref });
  return out;
}

/** The view after these events (a new object; the one given is left as it was). */
export function applyEvents(view: FactoryView, events: readonly FactoryEvent[]): FactoryView {
  let next: Record<string, unknown> = { ...view };
  let items = view.items;
  for (const e of events) {
    if (e.k === 'set' && e.key !== 'items') next = { ...next, [e.key]: e.value };
    else if (e.k === 'unset') {
      const { [e.key]: _gone, ...rest } = next;
      next = rest;
    } else if (e.k === 'item') {
      const ref = itemRef(e.item);
      items = items.some((i) => itemRef(i) === ref) ? items.map((i) => (itemRef(i) === ref ? e.item : i)) : [...items, e.item];
    } else if (e.k === 'item_drop') items = items.filter((i) => itemRef(i) !== e.ref);
  }
  return { ...(next as unknown as FactoryView), items };
}
