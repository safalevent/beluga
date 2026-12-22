import { KEPT_ASKED, NOT_COMMITTED, NOT_PUSHED, UNREADABLE } from '../workspaces/put-away.js';

/**
 * Nothing left on a factory unless you keep it (BLG-1669). Work that moved back is removed there at
 * once, not after cleanup's days: all of it went along, or it is Kept with why. What you asked to keep
 * (run_on_place keep) is marked Kept too. One that ended there is in the archive: its folder is gone,
 * its work is saved, and Restore brings it back, so it stays there and is not Kept (BLG-1708).
 * Short-lived run_on_place worktrees are run-there's own (removed when the command ends; swept at
 * start: sweepShortLived).
 */

export interface ResidueItem {
  readonly id: string;
  readonly name: string;
  readonly owner: string;
  readonly archived: boolean;
  /** It moved to another computer (Move To, Continue On): `continuedOn`. */
  readonly movedAway: boolean;
  /** You asked to keep it (run_on_place keep, or Keep on its row). */
  readonly keepAsked: boolean;
  /** It runs or waits now. */
  readonly busy: boolean;
  /** A run_on_place copy still on the short-lived list. */
  readonly shortLived?: boolean;
  /** Its Kept mark now, if any (its why). */
  readonly keptWhy?: string;
}

export interface ResiduePlan {
  readonly remove: readonly string[];
  /** Kept, with why: marked "Kept on <factory>" for its owner. */
  readonly keep: ReadonlyArray<{ readonly id: string; readonly owner: string; readonly name: string; readonly why: string }>;
  /** Marked Kept by an earlier version that looked for git in an archived folder: the mark goes. */
  readonly unmark: readonly string[];
}

export { KEPT_ASKED };

/** The marks that version made. */
const OLD_MARKS: ReadonlySet<string> = new Set([UNREADABLE, NOT_COMMITTED, NOT_PUSHED]);

export function planResidue(items: readonly ResidueItem[]): ResiduePlan {
  const remove: string[] = [];
  const keep: Array<ResiduePlan['keep'][number]> = [];
  const unmark: string[] = [];
  for (const it of items) {
    if (it.busy || it.shortLived) continue;
    if (it.keepAsked) {
      keep.push({ id: it.id, owner: it.owner, name: it.name, why: KEPT_ASKED });
      continue;
    }
    if (it.archived && it.movedAway) {
      // Files of it that could not move are only here now (BLG-1694).
      if (it.keptWhy) keep.push({ id: it.id, owner: it.owner, name: it.name, why: it.keptWhy });
      else remove.push(it.id);
    } else if (it.keptWhy && OLD_MARKS.has(it.keptWhy)) unmark.push(it.id);
  }
  return { remove, keep, unmark };
}

export interface ResiduePorts {
  readonly items: () => Promise<readonly ResidueItem[]>;
  /** Removed for good: its folder (scratch too) and its branch here. False: it refused. */
  readonly remove: (id: string) => Promise<boolean>;
  /** Mark it Kept, with why (undefined: not kept any more). */
  readonly markKept: (id: string, why: string | undefined) => void;
  /** Tell an owner what of theirs was kept, and why. */
  readonly tellOwner?: (owner: string, lines: readonly string[]) => void;
}

/** One sweep: remove what may go, mark what stays. → what it did. */
export async function runResidue(ports: ResiduePorts): Promise<{ readonly removed: readonly string[]; readonly kept: ResiduePlan['keep'] }> {
  const items = await ports.items();
  const plan = planResidue(items);
  const removed: string[] = [];
  for (const id of plan.remove) if (await ports.remove(id).catch(() => false)) removed.push(id);
  for (const id of plan.unmark) ports.markKept(id, undefined);
  const told = new Map<string, string[]>();
  for (const k of plan.keep) {
    const was = items.find((i) => i.id === k.id)?.keptWhy;
    if (was === k.why) continue;
    ports.markKept(k.id, k.why);
    if (k.owner && k.why !== KEPT_ASKED) told.set(k.owner, [...(told.get(k.owner) ?? []), `${k.name}: ${k.why}`]);
  }
  for (const [owner, lines] of told) ports.tellOwner?.(owner, lines);
  return { removed, kept: plan.keep };
}
