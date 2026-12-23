/**
 * A milestone at work, collapsed (PlanCanvas.tsx): a long chain of tasks as at most three columns,
 * so its box stays about as wide however many steps it has. Done (a ticked list), Now (full cards:
 * what's at work or waits for you) and Up next (a numbered list, in the order it can start). Before
 * it starts it's drawn whole, left to right. Plain math, no DOM and no ELK: what moves a task from
 * one column to the next is known in the same render, so everything glides at once.
 */
import type { MilestoneView, TaskView } from '@beluga/core/plans/progress.js';
import { type Box, COMPACT_STATES, MILESTONE, type MeasureText, type Point, type Size, TASK_CARD, guessWidth } from './plan-layout.js';

/** A milestone this many steps long (or longer) collapses once it's at work; a shorter one never does. */
export const COLLAPSE_STEPS = 4;

/**
 * A list's sizes (.morph and .column in PlanCanvas.module.css). `text` is a title's width, the same in
 * a list as on a card (TASK_CARD less its padding): it never wraps anew while one turns into the other.
 */
export const LIST = { text: TASK_CARD.width - 24, inset: 5, padX: 8, padY: 8, line: 17, mark: 18, markGap: 9, label: 22, gap: 32, more: 28, shown: 6 } as const;
export const ROW_WIDTH = LIST.text + 2 * LIST.padX + LIST.mark + LIST.markGap;
export const LIST_WIDTH = ROW_WIDTH + 2 * LIST.inset;
const CARD_GAP = 14;

export type ColumnKind = 'done' | 'now' | 'next';
export type OpenLists = Readonly<Partial<Record<ColumnKind, boolean>>>;

/** How many steps into its milestone each task is (0: nothing in it comes first). */
export function taskSteps(tasks: ReadonlyArray<{ readonly id: string; readonly blockedBy: readonly string[] }>): ReadonlyMap<string, number> {
  const by = new Map(tasks.map((t) => [t.id, t] as const));
  const steps = new Map<string, number>();
  const stepOf = (id: string, seen: ReadonlySet<string>): number => {
    const known = steps.get(id);
    if (known !== undefined) return known;
    const past = new Set(seen).add(id);
    const step = Math.max(-1, ...(by.get(id)?.blockedBy ?? []).filter((b) => by.has(b) && !past.has(b)).map((b) => stepOf(b, past))) + 1;
    if (!seen.size) steps.set(id, step);
    return step;
  };
  for (const t of tasks) stepOf(t.id, new Set());
  return steps;
}

/** It's long enough to collapse. */
export const isLong = (tasks: ReadonlyArray<{ readonly id: string; readonly blockedBy: readonly string[] }>): boolean => Math.max(-1, ...taskSteps(tasks).values()) + 1 >= COLLAPSE_STEPS;

/** Work on it began (its agent is there, or one of its tasks has moved) and it hasn't passed. */
export function atWork(m: Pick<MilestoneView, 'state' | 'tasks' | 'agent' | 'run'>): boolean {
  if (m.state === 'draft' || m.state === 'later' || m.state === 'passed' || (m.run.passedAt && m.state !== 'merging')) return false;
  return Boolean(m.agent) || m.tasks.some((t) => !WAITING.has(t.state) && t.state !== 'ready' && t.state !== 'missing');
}

const WAITING: ReadonlySet<string> = new Set(['draft', 'later', 'blocked']);

/**
 * Which column each task is in. Only what waits its turn is a row in Up next: anything at work, or
 * that waits for you, is a whole card in Now. Between two tasks (nothing at work for a moment) the
 * first one up stands in Now, so the box doesn't narrow and widen again.
 */
export function columnsOf(tasks: ReadonlyArray<Pick<TaskView, 'state' | 'queued' | 'forYou'> & { readonly id: string }>, steps: ReadonlyMap<string, number>): Readonly<Record<ColumnKind, readonly string[]>> {
  const inOrder = tasks.map((t, i) => ({ t, i, step: steps.get(t.id) ?? 0 })).sort((a, b) => a.step - b.step || a.i - b.i);
  const kindOf = (t: (typeof tasks)[number]): ColumnKind => (COMPACT_STATES.has(t.state) ? 'done' : WAITING.has(t.state) || (t.state === 'ready' && t.queued && !t.forYou) ? 'next' : 'now');
  const of = (kind: ColumnKind): string[] => inOrder.filter(({ t }) => kindOf(t) === kind).map(({ t }) => t.id);
  const next = of('next');
  const now = of('now');
  return now.length || !next.length ? { done: of('done'), now, next } : { done: of('done'), now: next.slice(0, 1), next: next.slice(1) };
}

/** Where a task is, collapsed: its card or its row, in the milestone's box. */
export interface Spot extends Box {
  readonly form: 'card' | 'row';
  /** Its number in Up next: tasks with the same one can run at the same time. */
  readonly step?: number;
  /** The first row with its number (the only one that shows it). */
  readonly first?: boolean;
  /** Past the end of a list that shows only some: it waits, unseen, at the list's “N more”. */
  readonly tucked?: boolean;
}

export interface Column {
  readonly kind: ColumnKind;
  readonly count: number;
  /** The list's panel (or, for Now, the room its cards take); its label sits LIST.label above it. */
  readonly box: Box;
  /** A list longer than it shows: how many are tucked away (0: all are out, and it can be shortened), and where that's said. */
  readonly more?: { readonly hidden: number; readonly y: number };
}

export interface Collapsed {
  /** Its room, as ELK would say it: the head's included. */
  readonly size: Size;
  readonly spots: ReadonlyMap<string, Spot>;
  /** All three, always (an empty one has no `count`): one that comes or goes fades where it belongs. */
  readonly columns: readonly Column[];
  /** One arrow from each column to the next. */
  readonly arrows: ReadonlyArray<readonly [Point, Point]>;
}

/** The three columns laid out, each centred on the tallest. */
export function collapse(tasks: ReadonlyArray<{ readonly id: string; readonly title: string }>, columns: Readonly<Record<ColumnKind, readonly string[]>>, steps: ReadonlyMap<string, number>, cardWidth: number, open: OpenLists = {}, measure: MeasureText = guessWidth): Collapsed {
  const titles = new Map(tasks.map((t) => [t.id, t.title] as const));
  // A pixel short of the room, so rounding never puts a title on one line that the screen wraps.
  const rowHeight = (id: string): number => 2 * LIST.padY + LIST.line * (measure(titles.get(id) ?? '', 13, 550) > LIST.text - 1 ? 2 : 1);
  const top = MILESTONE.head + LIST.label;
  const numbers = new Map([...new Set(columns.next.map((id) => steps.get(id) ?? 0))].map((s, i) => [s, i + 1] as const));

  // Each column on its own, from 0: its rows or cards, and how tall it is.
  const made = (['done', 'now', 'next'] as const).map((kind) => {
    const ids = columns[kind];
    if (kind === 'now') {
      const cards = ids.map((id, i) => ({ id, y: i * (TASK_CARD.height + CARD_GAP), height: TASK_CARD.height, tucked: false }));
      return { kind, ids, width: cardWidth, height: ids.length ? ids.length * (TASK_CARD.height + CARD_GAP) - CARD_GAP : 0, rows: cards, more: undefined };
    }
    const long = ids.length > LIST.shown + 1;
    // What's next first, what's done last: the rows tucked away are the ones furthest from now.
    const out = new Set(!long || open[kind] ? ids : kind === 'done' ? ids.slice(-LIST.shown) : ids.slice(0, LIST.shown));
    let y: number = LIST.inset + (long && kind === 'done' ? LIST.more : 0);
    const rows = ids.map((id) => {
      const height = rowHeight(id);
      if (!out.has(id)) return { id, y: kind === 'done' ? LIST.inset : -1, height, tucked: true };
      const at = { id, y, height, tucked: false };
      y += height;
      return at;
    });
    const more = long ? { hidden: ids.length - out.size, y: kind === 'done' ? LIST.inset : y } : undefined;
    const height = y + LIST.inset + (long && kind === 'next' ? LIST.more : 0);
    return { kind, ids, width: LIST_WIDTH, height, rows: rows.map((r) => (r.y < 0 ? { ...r, y: y - r.height } : r)), more };
  });

  const tallest = Math.max(0, ...made.filter((c) => c.ids.length).map((c) => c.height));
  const spots = new Map<string, Spot>();
  const placed: Column[] = [];
  let x: number = MILESTONE.side;
  for (const c of made) {
    const box = { x, y: Math.round(top + Math.max(0, tallest - c.height) / 2), width: c.width, height: c.height };
    placed.push({ kind: c.kind, count: c.ids.length, box, ...(c.more ? { more: c.more } : {}) });
    let last: number | undefined;
    for (const r of c.rows) {
      const step = c.kind === 'next' ? numbers.get(steps.get(r.id) ?? 0) : undefined;
      const inset = c.kind === 'now' ? 0 : LIST.inset;
      spots.set(r.id, { x: x + inset, y: box.y + r.y, width: c.width - 2 * inset, height: r.height, form: c.kind === 'now' ? 'card' : 'row', ...(step ? { step, first: step !== last } : {}), ...(r.tucked ? { tucked: true } : {}) });
      last = step;
    }
    if (c.ids.length) x += c.width + LIST.gap;
  }
  const shown = placed.filter((c) => c.count);
  const mid = Math.round(top + tallest / 2);
  const arrows = shown.slice(1).map((c, i) => [{ x: shown[i]!.box.x + shown[i]!.box.width + 4, y: mid }, { x: c.box.x - 4, y: mid }] as const);
  return { size: { width: x - LIST.gap + MILESTONE.side, height: top + tallest }, spots, columns: placed, arrows };
}

/** Its key among the folds (Folds): apart from the fold of the same milestone once it passed. */
export const atWorkFold = (milestoneId: string): string => `${milestoneId}:at-work`;

/**
 * How far to move a plan just laid out anew so that what you look at stays put: the milestone `on`
 * keeps its middle and its top; when that would push its left side out of view, its left side stays in.
 */
export function stay(was: Box | undefined, is: Box | undefined, view: { readonly x: number; readonly zoom: number } | undefined, margin = 24): Point {
  if (!was || !is) return { x: 0, y: 0 };
  let x = was.x + was.width / 2 - is.width / 2;
  if (view) {
    const edge = Math.round((margin - view.x) / view.zoom);
    if (x < edge && is.width > was.width) x = edge;
  }
  // To the half pixel, never rounded: back again is exactly where it was, which a glide turned round half way needs.
  return { x: x - is.x, y: was.y - is.y };
}
