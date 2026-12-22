import type { Signal } from '../layout/attention-model.js';
import type { RemoteSource, RemoteWorkspace, Tagged } from './remote-work.js';

/**
 * A computer's or factory's rows as this computer's are (layout/nesting.ts, which that place's snapshot
 * takes its links from): a worktree a chat works in is part of the chat's row, and one with a
 * conversation of its own is under the chat that started it. One model for the Factories
 * section, your projects, and Group By. A worktree whose chat isn't among the rows keeps its own, so
 * no work disappears. Pure (tests/factory-sidebar-model.test.ts).
 */

/** A chat or worktree there, and the project it is in there. */
export type PlacedRow = Tagged<RemoteWorkspace & { readonly projectId: string; readonly project: string }>;

export interface RemoteNode {
  readonly row: PlacedRow;
  readonly children: readonly RemoteNode[];
  /** The worktrees the chat works in: no rows, but their projects, git state and work show on the chat's. */
  readonly own: readonly PlacedRow[];
  /** The projects a chat works in, for its chips: not the one it is listed under. */
  readonly worksIn: readonly string[];
}

/** Every chat and worktree of these places (a main folder's conversation is its project's). */
export const placedRows = (sources: readonly RemoteSource[]): PlacedRow[] =>
  sources.flatMap((src) =>
    (src.snapshot?.projects ?? []).flatMap((p) =>
      p.workspaces
        .filter((w) => w.kind !== 'main')
        .map((w) => ({ machine: src.machine, item: { ...w, projectId: p.id, project: p.name }, offline: !src.live || src.machine.status !== 'online', ...(src.at !== undefined ? { at: src.at } : {}) })),
    ),
  );

export const rowKey = (t: Tagged<{ readonly id: string }>): string => `${t.machine.id}/${t.item.id}`;

/**
 * The rows as trees. `keep`: the rows a list is about: one of them shows with everything under it,
 * and a chat that isn't one shows when it works in one (its worktree is in the project you look at).
 * `inProject`: what is in the project listed, so a chat's chips don't repeat it.
 */
export function nestRows(rows: readonly PlacedRow[], keep: (row: PlacedRow) => boolean = () => true, inProject: (row: PlacedRow) => boolean = () => false): RemoteNode[] {
  const byKey = new Map(rows.map((r) => [rowKey(r), r]));
  const parentOf = (r: PlacedRow): PlacedRow | undefined => {
    const id = r.item.under ?? r.item.chat;
    return id === undefined || id === r.item.id ? undefined : byKey.get(`${r.machine.id}/${id}`);
  };
  /** Its way up ends at a row: a damaged list that goes in a circle leaves each on its own. */
  const reachesTop = (r: PlacedRow): boolean => {
    const seen = new Set<PlacedRow>();
    for (let at: PlacedRow | undefined = r; at; at = parentOf(at)) {
      if (seen.has(at)) return false;
      seen.add(at);
    }
    return true;
  };
  const kids = new Map<string, PlacedRow[]>();
  const tops: PlacedRow[] = [];
  for (const r of rows) {
    const parent = reachesTop(r) ? parentOf(r) : undefined;
    if (parent) kids.set(rowKey(parent), [...(kids.get(rowKey(parent)) ?? []), r]);
    else tops.push(r);
  }
  const node = (r: PlacedRow, all: boolean): RemoteNode | undefined => {
    const whole = all || keep(r);
    const under = kids.get(rowKey(r)) ?? [];
    const own = under.filter((k) => k.item.chat === r.item.id);
    // What sits under one of its own worktrees moves up to the chat, so it keeps a row.
    const children = under.flatMap((k) => (own.includes(k) ? (kids.get(rowKey(k)) ?? []) : [k])).flatMap((k) => node(k, whole) ?? []);
    if (!whole && !children.length && !own.some(keep)) return undefined;
    const worksIn = [...new Set(own.filter((k) => !inProject(k)).map((k) => k.item.project))];
    const git = r.item.git ?? own.find((k) => k.item.git)?.item.git;
    return { row: git ? { ...r, item: { ...r.item, git } } : r, children, own, worksIn };
  };
  return tops.flatMap((r) => node(r, false) ?? []);
}

/** Everything under a row, at any depth. */
export const allBelow = (n: RemoteNode): readonly PlacedRow[] => n.children.flatMap((k) => [k.row, ...k.own, ...allBelow(k)]);

/**
 * What shows under a row while it is folded, as on this Mac: a worktree you're in, or one with a
 * conversation of its own that needs you or has news.
 */
export function shownFolded(n: RemoteNode, here: string | undefined, signalOf: (row: PlacedRow) => Signal): readonly RemoteNode[] {
  const matters = (r: PlacedRow): boolean => {
    const { level } = signalOf(r);
    return rowKey(r) === here || level === 'needs' || level === 'unread';
  };
  return n.children.filter((k) => [k.row, ...allBelow(k)].some(matters));
}

/** A chat's signal with its worktrees': it works while its agent works in one, and folded, while anything under it does. */
export function signalWith(n: RemoteNode, folded: boolean, signalOf: (row: PlacedRow) => Signal): Signal {
  const own = signalOf(n.row);
  if (own.working || own.level !== 'idle') return own;
  const working = [...n.own, ...(folded ? allBelow(n) : [])].some((r) => signalOf(r).working);
  return working ? { ...own, level: 'working', working: true, tip: own.tip || 'Working' } : own;
}
