import { z } from 'zod';
import type { FactoryView } from './factory.js';

/**
 * What you did to a chat or worktree on a factory while it couldn't be reached: Settle, Un-settle,
 * Archive or Delete. It shows here at once and goes to the factory when it's back
 * (machines/factory-later.ts). Browser-safe.
 */

export const LATER_CHANGES = ['settle', 'unsettle', 'archive', 'delete'] as const;
export const LaterChange = z.enum(LATER_CHANGES);
export type LaterChange = z.infer<typeof LaterChange>;

/** One of them, as the screens see it (FactoryView.later). Said here, never by the factory. */
export const LaterView = z
  .object({
    /** The chat's or worktree's id there. */
    id: z.string().min(1).max(200),
    name: z.string().max(200),
    change: LaterChange,
    /** The factory has it: shown a moment longer, until its own view agrees. */
    sent: z.literal(true).optional(),
  })
  .strict();
export type LaterView = z.infer<typeof LaterView>;

/** The change a screen's call makes, when it can wait. */
export function laterOf(method: string, args: readonly unknown[]): { readonly id: string; readonly change: LaterChange } | undefined {
  const first = args[0];
  if (typeof first !== 'string') return undefined;
  switch (method) {
    case 'triage.settle':
    case 'triage.unsettle':
      return first.startsWith('ws:') ? { id: first.slice(3), change: method === 'triage.settle' ? 'settle' : 'unsettle' } : undefined;
    case 'workspaces.archive':
      return { id: first, change: 'archive' };
    case 'workspaces.remove':
      return { id: first, change: 'delete' };
    default:
      return undefined;
  }
}

const RANK: Readonly<Record<LaterChange, number>> = { settle: 0, unsettle: 0, archive: 1, delete: 2 };

/** Of two changes to one chat, the one that counts: the later, but a settle never undoes an archive, nor an archive a delete. */
export const laterWins = (was: LaterChange | undefined, next: LaterChange): LaterChange => (was !== undefined && RANK[was] > RANK[next] ? was : next);

/** It takes the chat out of every list. */
export const takesAway = (change: LaterChange): boolean => change === 'archive' || change === 'delete';

/** The view with what waits on it: what you archived or deleted is gone, a chat's worktrees with it. */
export function withLater(view: FactoryView, later: readonly LaterView[]): FactoryView {
  const { later: _theirs, ...rest } = view;
  if (!later.length) return view.later ? rest : view;
  const gone = new Set(later.filter((l) => takesAway(l.change)).map((l) => l.id));
  return { ...rest, items: view.items.filter((i) => !gone.has(i.item.id) && !(i.chat && gone.has(i.chat))), later: [...later] };
}

const DONE: Readonly<Record<LaterChange, string>> = { settle: 'Settled', unsettle: 'Un-settled', archive: 'Archived', delete: 'Deleted' };
/** "Settled “Fix the login”", for a list of what waits. */
export const laterLine = (l: Pick<LaterView, 'change' | 'name'>): string => `${DONE[l.change]} “${l.name}”`;
