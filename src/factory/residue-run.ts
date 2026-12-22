import path from 'node:path';
import type { Store } from '../core/store.js';
import type { WorkspaceController } from '../core/workspace-controller.js';
import { liveFrom } from '../core/plans/progress.js';
import { KEPT_ASKED, type ResidueItem, runResidue } from './residue.js';
import { ShortLived } from './run-there.js';

/**
 * The factory's residue sweep on its daemon (BLG-1669): at start, every hour, and soon after a
 * worktree moves away (workspaces.moveDone). See residue.ts for what goes and what stays.
 */

const HOUR_MS = 3_600_000;
const SOON_MS = 5_000;
/** What the sweep needs of the daemon. */
export interface ResidueSession {
  readonly store: Store;
  readonly workspaces?: WorkspaceController;
}

const sweeps = new WeakMap<object, () => void>();

export interface ResidueRunDeps {
  readonly session: ResidueSession;
  /** ~/.beluga/factory */
  readonly dir: string;
  readonly ownerOf?: (channel: string) => string | undefined;
  readonly log?: (line: string) => void;
}

/** The items on this factory now. */
function itemsOf(d: ResidueRunDeps): ResidueItem[] {
  const state = d.session.store.getState();
  const live = liveFrom(state);
  const shortLived = new Set(new ShortLived(path.join(d.dir, 'run-there.json')).list());
  const all = state.projects.flatMap((p) => p.workspaces).filter((w) => w.kind === 'worktree' || (w.kind === 'chat' && w.archived && w.continuedOn));
  // A chat's removal takes what is under it: its own worktrees and threads are looked at before it.
  all.sort((a, b) => Number(a.kind === 'chat') - Number(b.kind === 'chat'));
  return all.map((w): ResidueItem => {
    const ch = `ws:${w.id}`;
    return {
      id: w.id,
      name: w.name,
      owner: d.ownerOf?.(ch) ?? '',
      archived: Boolean(w.archived),
      movedAway: Boolean(w.continuedOn),
      keepAsked: w.kept?.why === KEPT_ASKED,
      busy: live.busy(ch) || live.asking(ch),
      shortLived: shortLived.has(w.id),
      ...(w.kept ? { keptWhy: w.kept.why } : {}),
    };
  });
}

export function sweepResidue(d: ResidueRunDeps): Promise<{ readonly removed: readonly string[] }> {
  const ctl = d.session.workspaces;
  if (!ctl) return Promise.resolve({ removed: [] });
  return runResidue({
    items: async () => itemsOf(d),
    remove: (id) => ctl.remove(id, { quiet: true }),
    markKept: (id, why) => ctl.manager.markKept(id, why),
    tellOwner: (_owner, lines) => d.log?.(`factory: kept for their owner (nothing lost): ${lines.join('; ')}`),
  });
}

/** Sweep now (at start), every hour, and soon after a move away. → stop. */
export function startResidue(d: ResidueRunDeps): () => void {
  let timer: NodeJS.Timeout | undefined;
  const once = (): void => void sweepResidue(d).catch((err: unknown) => d.log?.(`factory: couldn't sweep leftovers: ${String(err)}`));
  const soon = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(once, SOON_MS);
    timer.unref?.();
  };
  sweeps.set(d.session, soon);
  once();
  const hourly = setInterval(once, HOUR_MS);
  hourly.unref();
  return () => {
    clearInterval(hourly);
    if (timer) clearTimeout(timer);
    sweeps.delete(d.session);
  };
}

/** A worktree moved away from this factory: sweep soon (no-op off a factory). */
export const residueSoon = (session: object): void => sweeps.get(session)?.();
