import { type ThreadState, isThreadWorking, threadRank, threadsGo } from '../../../src/shared/threads';
import type { ConvSummary, ThreadCountView, ThreadFamilyView } from './link/protocol';

/** Child threads as the phone lists them and asks about them (1.47). Pure: no React. */

export interface ConvRow {
  readonly conv: ConvSummary;
  /** How far under the top of the list: its parent's row is just above it. */
  readonly depth: number;
}

/**
 * The rows of a project from a Mac that still lists threads (a newer one keeps them in their chat's
 * Threads sheet): each child after its parent, the rest in the order they came. A child whose
 * parent isn't in the list is a row of its own, so nothing the Mac sends drops out.
 */
export function nestRows(convs: readonly ConvSummary[]): ConvRow[] {
  const topics = new Set(convs.map((c) => c.topic));
  const under = new Map<string, ConvSummary[]>();
  for (const c of convs) if (c.parent && topics.has(c.parent)) under.set(c.parent, [...(under.get(c.parent) ?? []), c]);
  const rows: ConvRow[] = [];
  const seen = new Set<string>();
  const add = (conv: ConvSummary, depth: number): void => {
    if (seen.has(conv.topic)) return;
    seen.add(conv.topic);
    rows.push({ conv, depth });
    for (const child of under.get(conv.topic) ?? []) add(child, depth + 1);
  };
  for (const c of convs) if (!c.parent || !topics.has(c.parent)) add(c, 0);
  // Parents that point at each other never come up from the top: they still get a row.
  for (const c of convs) add(c, 0);
  return rows;
}

/**
 * What an archive or a delete sends: "with", so an older Mac takes the threads along too, and a newer
 * one knows that you were told. Undefined: there are none, or the Mac refuses an argument it doesn't know.
 */
export function branchChildren(supported: boolean, family: ThreadCountView | undefined): 'with' | undefined {
  return supported && family?.count ? 'with' : undefined;
}

/** What happens to a chat's threads, in the Mac's words. A delete that would lose work in one is refused: only the Mac can name that work. */
export function threadsNotice(action: 'archive' | 'delete', family: ThreadCountView): string {
  return [...threadsGo(action, family), ...(action === 'delete' ? ['If one has uncommitted files, or commits pushed nowhere, nothing is deleted.'] : [])].join(' ');
}

/** One row of a chat's Threads sheet: a child thread, or a native sub-agent (read-only: no Stop, no page). */
export type FamilyRow = ({ readonly kind: 'thread' } & ThreadFamilyView['children'][number]) | ({ readonly kind: 'agent'; readonly working: boolean; readonly topic?: undefined } & NonNullable<ThreadFamilyView['agents']>[number]);

/** Threads and native sub-agents in one list, as on the Mac: needs you, then working, then finished; threads first within each. */
export function familyRows(family: ThreadFamilyView): FamilyRow[] {
  const rows: FamilyRow[] = [...family.children.map((c): FamilyRow => ({ kind: 'thread', ...c })), ...[...(family.agents ?? [])].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)).map((a): FamilyRow => ({ kind: 'agent', ...a, working: isThreadWorking(a.state as ThreadState) }))];
  return rows.map((row, i) => ({ row, i })).sort((a, b) => rank(a.row.state) - rank(b.row.state) || a.i - b.i).map(({ row }) => row);
}

/** How many of a family's rows work now, threads and native sub-agents alike. */
export function familyRunning(family: ThreadFamilyView): number {
  return familyRows(family).filter((r) => r.working).length;
}

/** A newer Mac may send a state this phone doesn't know: it sorts with the finished ones. */
const rank = (state: string): number => threadRank(state as ThreadState);
