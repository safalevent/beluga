import type { Signal } from '../layout/attention-model.js';
import type { RemoteSource, RemoteWorkspace, Tagged } from './remote-work.js';

/**
 * A computer's or factory's rows with each worktree under its chat, as this Mac's are
 * (layout/nesting.ts, which that place's snapshot takes its links from). One model for the Factories
 * section, your projects, and Group By. A worktree whose chat isn't among the rows keeps its own, so
 * no work disappears. Pure (tests/factory-sidebar-model.test.ts).
 */

/** A chat or worktree there, and the project it is in there. */
export type PlacedRow = Tagged<RemoteWorkspace & { readonly projectId: string; readonly project: string }>;

export interface RemoteNode {
  readonly row: PlacedRow;
  readonly children: readonly RemoteNode[];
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
 * and a chat that isn't one shows with only what is (its worktree in the project you look at).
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
    const children = under.flatMap((k) => node(k, whole) ?? []);
    if (!whole && !children.length) return undefined;
    const worksIn = [...new Set(under.filter((k) => k.item.chat === r.item.id && !inProject(k)).map((k) => k.item.project))];
    return { row: r, children, worksIn };
  };
  return tops.flatMap((r) => node(r, false) ?? []);
}

/** Everything under a row, at any depth. */
export const allBelow = (n: RemoteNode): readonly PlacedRow[] => n.children.flatMap((k) => [k.row, ...allBelow(k)]);

/**
 * What shows under a row while it is folded, as on this Mac: a worktree you're in, or one with a
 * conversation of its own that needs you or has news. What a chat's own worktree needs is on the chat.
 */
export function shownFolded(n: RemoteNode, here: string | undefined, signalOf: (row: PlacedRow) => Signal): readonly RemoteNode[] {
  const matters = (r: PlacedRow): boolean => {
    if (r.item.chat !== undefined) return false;
    const { level } = signalOf(r);
    return rowKey(r) === here || level === 'needs' || level === 'unread';
  };
  return n.children.filter((k) => [k.row, ...allBelow(k)].some(matters));
}

/** A chat's signal with its worktrees': it works while its agent works in one, and folded, while anything under it does. */
export function signalWith(n: RemoteNode, folded: boolean, signalOf: (row: PlacedRow) => Signal): Signal {
  const own = signalOf(n.row);
  if (own.working || own.level !== 'idle') return own;
  const working = allBelow(n).some((r) => (folded || r.item.chat === n.row.item.id) && signalOf(r).working);
  return working ? { ...own, level: 'working', working: true, tip: own.tip || 'Working' } : own;
}
