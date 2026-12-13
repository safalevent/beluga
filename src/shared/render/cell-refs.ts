import { type InlineElement, readInline } from './inline-model.js';

/**
 * A table cell's text cut into words and the refs in it ("task:BLG-12: link agents" → the task,
 * then ": link agents"), so a cell draws a task, a worktree, a plan or a chat as its chip, as a
 * sentence does. Only refs with their prefix count: free text never turns into a chip. A ref that
 * doesn't read as one (a bad key) stays words. Pure, shared with the phone (tested in
 * tests/mac-views.test.ts).
 */

export type CellRefKind = 'task' | 'worktree' | 'plan' | 'chat';
export type CellRef = Extract<InlineElement, { readonly kind: CellRefKind }>;
export type CellPiece = { readonly text: string } | { readonly ref: CellRef; readonly raw: string };

const REF = /(?<![\w/.-])(task|worktree|plan|chat):(\S+)/gi;
/** What ends a sentence or a list after a ref ("task:BLG-12:", "worktree:wt-…,"), not part of it. */
const TRAIL = /[.,;:!?)\]'"]+$/;
const KINDS: ReadonlySet<string> = new Set<CellRefKind>(['task', 'worktree', 'plan', 'chat']);

const isCellRef = (el: InlineElement | undefined): el is CellRef => el !== undefined && KINDS.has(el.kind);

export function splitCellRefs(text: string): CellPiece[] {
  if (!text.includes(':')) return [{ text }];
  const pieces: CellPiece[] = [];
  let at = 0;
  for (const m of text.matchAll(REF)) {
    const raw = `${m[1]}:${m[2]!.replace(TRAIL, '')}`;
    const el = readInline(raw);
    if (!isCellRef(el)) continue;
    if (m.index > at) pieces.push({ text: text.slice(at, m.index) });
    pieces.push({ ref: el, raw });
    at = m.index + raw.length;
  }
  if (at < text.length) pieces.push({ text: text.slice(at) });
  return pieces.length ? pieces : [{ text }];
}

/** Whether a cell has any ref worth a chip (so a plain cell keeps its quick path). */
export const hasCellRefs = (text: string): boolean => splitCellRefs(text).some((p) => 'ref' in p);
