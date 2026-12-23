import { promises as fs } from 'node:fs';
import path from 'node:path';
import { liveFrom } from '../core/plans/progress.js';
import type { DomainState, Store } from '../core/store.js';
import { familyHolds } from '../core/threads/family.js';
import { mapLimited } from '../workspaces/disk.js';
import { type GitReading, type PutAwayFacts, isDue } from '../workspaces/put-away.js';
import type { DeleteLoss, Workspace } from '../workspaces/types.js';
import { dailyBackup } from './backup.js';
import { type CleanupItem, type CleanupPlan, runCleanup } from './cleanup.js';
import type { HealthLevel, HealthPorts } from './health.js';
import { KEPT_ASKED } from './residue.js';
import type { FactoryRuns } from './runs-here.js';
import { lockedNow } from './lock.js';
import { checkDevice, lockHealth, readDevice } from './lock-check.js';

/**
 * The factory's upkeep on its daemon (BLG-1542): what health.ts reads (the disk where Beluga keeps
 * its work, the model servers in use, the sign-ins) and holds (the queue), and once a day the
 * cleanup (cleanup.ts) and the backup (backup.ts) into the admin's folder.
 */

const PROBE_MS = 4_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** A model server answers when it gives any HTTP answer at all (a 404 too): it is up. */
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(PROBE_MS) });
    return true;
  } catch {
    return false;
  }
}

export function healthPorts(runs: FactoryRuns, home: string, notify: (text: string, level: HealthLevel) => void): HealthPorts {
  return {
    disk: async () => {
      const st = await fs.statfs(home);
      return { freeBytes: st.bavail * st.bsize, totalBytes: st.blocks * st.bsize };
    },
    endpoints: () => runs.endpointsInUse(),
    probe: answers,
    signIns: () => runs.signInReadings(),
    hold: (scope, why) => runs.queue?.hold(scope, why),
    notify: (text, level) => notify(text, level),
    // The device lock (BLG-1583): read-only, the same check as `beluga factory lock check`.
    lock: async () => (lockedNow(path.join(home, 'factory')) ? lockHealth(checkDevice(await readDevice())) : undefined),
  };
}

/** What the cleanup needs of the workspace controller. */
export interface CleanupWorkspaces {
  /** `auto`: refused while something under it works or needs you. */
  archive(id: string, force?: boolean, opts?: { readonly quiet?: boolean; readonly auto?: boolean }): Promise<boolean>;
  deleteLoss(id: string): Promise<DeleteLoss>;
  readonly manager: { markPutAway(id: string, why: string): void };
}

export interface CleanupDeps {
  readonly store: Store;
  readonly workspaces?: CleanupWorkspaces;
  /** Why each was kept, as its conversation was last told (worktree id → why): said once, not every day. */
  readonly told?: Map<string, string>;
}

export interface DailyUpkeepDeps extends CleanupDeps {
  readonly home: string;
  readonly dir: string;
  readonly notify: (text: string, level: HealthLevel) => void;
}

/** Each is a few git processes, and maybe a fetch: a factory with many worktrees never runs them all at once. */
const GIT_AT_ONCE = 4;

/** What git and GitHub say would be lost: work that merged (squashed too) counts as safe. Undefined: couldn't tell. */
const readingOf = (ctl: CleanupWorkspaces, id: string): Promise<GitReading | undefined> =>
  ctl.deleteLoss(id).then(
    (loss) => ({ uncommitted: loss.files > 0, unpushed: loss.unpushed > 0 }),
    () => undefined,
  );

/** When its folder was made. A restore makes it again, so what you just restored isn't old. */
const madeAt = (dir: string): Promise<number> =>
  fs.stat(dir).then(
    (s) => s.birthtimeMs,
    () => 0,
  );

/** A worktree's activity, with that of the chat it works for: such a worktree has no conversation of its own. `queued`: the queue's channels. */
function factsOf(state: DomainState, w: Workspace, queued: ReadonlySet<string>, folderAt: number): PutAwayFacts {
  const live = liveFrom(state);
  const chat = w.chat ? state.projects.flatMap((p) => p.workspaces).find((x) => x.id === w.chat) : undefined;
  const both = chat ? [w, chat] : [w];
  const works = (x: Workspace): boolean => {
    const channel = `ws:${x.id}`;
    return queued.has(channel) || live.busy(channel) || live.asking(channel) || familyHolds(state, x.id) || state.claudeCode.sessions.some((s) => s.workspaceId === x.id && s.status === 'working');
  };
  return {
    lastAt: Math.max(folderAt, ...both.map((x) => Math.max(x.usage?.lastAt ?? 0, x.createdAt))),
    busy: Boolean(w.pending) || both.some(works),
    prOpen: state.prs[w.id]?.state === 'OPEN',
    keepAsked: Boolean(w.stay ?? chat?.stay) || w.kept?.why === KEPT_ASKED,
    outside: Boolean(w.external),
  };
}

/** Why it went, for its row under Archived. */
function putAwayWhy(state: DomainState, w: Workspace, days: number): string {
  const what = state.prs[w.id]?.state === 'MERGED' ? 'merged' : w.status?.ahead === 0 ? 'nothing new on its branch' : 'nothing in it that is only there';
  return `${what}, quiet for ${days} days`;
}

/** Said in the item's own conversation, where only who may see it reads it: never in the room, which every member reads. */
function tellKept(deps: CleanupDeps, kept: CleanupPlan['kept']): void {
  const told = deps.told ?? new Map<string, string>();
  for (const id of [...told.keys()]) if (!kept.some((k) => k.id === id)) told.delete(id);
  const all = deps.store.getState().projects.flatMap((p) => p.workspaces);
  for (const k of kept) {
    if (told.get(k.id) === k.why) continue;
    told.set(k.id, k.why);
    deps.store.dispatch({ type: 'system', channel: `ws:${all.find((w) => w.id === k.id)?.chat ?? k.id}`, text: `The factory’s cleanup kept the worktree ${k.name}: ${k.why}.`, level: 'info' });
  }
}

/** One cleanup of this factory's worktrees (cleanup.ts has the rules). */
export async function cleanWorktrees(runs: Pick<FactoryRuns, 'queue' | 'ownerOf'>, deps: CleanupDeps, afterDays: number, now = Date.now()): Promise<CleanupPlan & { readonly archived: readonly string[] } | undefined> {
  const ctl = deps.workspaces;
  if (!ctl) return undefined;
  const live = (): Workspace[] => deps.store.getState().projects.flatMap((p) => p.workspaces).filter((w) => w.kind === 'worktree' && !w.archived);
  const facts = async (w: Workspace): Promise<PutAwayFacts> => {
    const folderAt = await madeAt(w.path);
    const queued = new Set([...(runs.queue?.runs().running ?? []), ...(runs.queue?.line() ?? [])].map((r) => r.key));
    return factsOf(deps.store.getState(), w, queued, folderAt);
  };
  return runCleanup(
    {
      items: () =>
        mapLimited(
          live(),
          async (w): Promise<CleanupItem> => {
            const f = await facts(w);
            const git = isDue(f, now, afterDays) ? await readingOf(ctl, w.id) : undefined;
            return { id: w.id, owner: runs.ownerOf(`ws:${w.id}`) ?? '', name: w.name, ...f, ...(git ? { git } : {}) };
          },
          GIT_AT_ONCE,
        ),
      archive: async (id) => {
        // Reading them all takes a while: work may have started in it since.
        const w = live().find((x) => x.id === id);
        const f = w && (await facts(w));
        if (!w || !f || !isDue(f, now, afterDays) || !(await ctl.archive(id, false, { quiet: true, auto: true }))) return false;
        ctl.manager.markPutAway(id, putAwayWhy(deps.store.getState(), w, Math.floor((now - f.lastAt) / DAY_MS)));
        return true;
      },
      removeScratch: async () => undefined,
      tellKept: (kept) => tellKept(deps, kept),
      now: () => now,
    },
    { afterDays, scratchDays: 7 },
  );
}

/** Cleanup and the backup once a day (checked every hour). */
export function startDailyUpkeep(runs: FactoryRuns, deps: DailyUpkeepDeps): NodeJS.Timeout {
  let lastDay = '';
  const told = new Map<string, string>();
  const once = async (): Promise<void> => {
    const day = new Date().toISOString().slice(0, 10);
    if (day === lastDay) return;
    lastDay = day;
    const upkeep = runs.upkeep();
    if (upkeep.backupFolder) {
      try {
        dailyBackup(deps.dir, upkeep.backupFolder, path.join(deps.home, 'identity.json'));
      } catch (err) {
        deps.notify(`the daily backup to ${upkeep.backupFolder} failed: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      }
    }
    await cleanWorktrees(runs, { ...deps, told }, upkeep.cleanupDays);
  };
  const timer = setInterval(() => void once().catch(() => undefined), HOUR_MS);
  timer.unref();
  return timer;
}
