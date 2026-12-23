import type { ItemPick } from './factory.js';

type Workspaces = ReadonlyArray<{ readonly workspaces: ReadonlyArray<{ readonly id: string }> }>;

/**
 * The state with one member's own pick on a chat of a factory (BLG-1766). The chat's record holds
 * the pick of whoever's turn it was last, so a model picker reads theirs from here. No pick: the same state.
 */
export function withPick<S extends { readonly projects: Workspaces }>(state: S, id: string, pick: ItemPick | undefined): S {
  if (!pick) return state;
  const mine = (w: { readonly id: string }): { readonly id: string } => {
    const { agent: _agent, model: _model, effort: _effort, ...rest } = w as { readonly id: string; readonly agent?: unknown; readonly model?: unknown; readonly effort?: unknown };
    return { ...rest, ...(pick.agent ? { agent: pick.agent } : {}), ...(pick.model ? { model: pick.model } : {}), ...(pick.effort !== undefined ? { effort: pick.effort } : {}) };
  };
  return { ...state, projects: state.projects.map((p) => (p.workspaces.some((w) => w.id === id) ? { ...p, workspaces: p.workspaces.map((w) => (w.id === id ? mine(w) : w)) } : p)) };
}
