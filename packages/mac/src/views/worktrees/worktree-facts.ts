import type { AppState } from '../../../../../src/core/store.js';
import { ownerChatOf } from '../../../../../src/ui/workspace-models.js';
import type { Workspace } from '../../../../../src/workspaces/types.js';
import { workspaceSignal } from '../../layout/attention-model.js';
import { lastActiveOf } from '../usage/usage-model.js';
import { type RowFacts, filterRows, totals, worktreeRows } from './worktrees-model.js';

/** What a worktree is doing now. One that a chat works in has no conversation of its own: it is the chat's. */
export function factsIn(state: AppState, now: number): (ws: Workspace) => RowFacts {
  return (ws) => {
    const chat = ownerChatOf(state.projects, ws);
    const levels = [ws, ...(chat ? [chat] : [])].map((w) => workspaceSignal(state, w, now).level);
    return {
      mood: levels.includes('needs') ? 'needs' : levels.includes('working') ? 'working' : 'quiet',
      lastActive: Math.max(lastActiveOf(state, ws), chat ? lastActiveOf(state, chat) : 0),
      ...(chat ? { chat: { id: chat.id, name: chat.name } } : {}),
    };
  };
}

/** A place's worktrees in a line, for the menu that picks the place. */
export interface PlaceWorktrees {
  readonly count: number;
  readonly bytes: number;
  readonly ready: number;
}

export function placeWorktrees(state: AppState, now: number): PlaceWorktrees {
  const rows = worktreeRows(state, now, factsIn(state, now));
  return { count: rows.length, bytes: totals(rows, {}).bytes, ready: filterRows(rows, 'ready').length };
}
