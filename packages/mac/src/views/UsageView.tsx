import { useCallback, useEffect, useState } from 'react';
import { Button, Empty, EmptyActions } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { useProjectsState } from '../lib/projects-state.js';
import { stillLoading } from '../lib/projects-state-model.js';
import { ProjectsLoading } from '../work/NoProjects.js';
import { ActivityCard } from './usage/ActivityCard.js';
import { Breakdown } from './usage/Breakdown.js';
import { CleanupCard } from './usage/CleanupCard.js';
import { EarningsSummaryCard } from './usage/EarningsSummaryCard.js';
import { PlanCard } from './usage/PlanCard.js';
import { type PlanLimit, SessionsCard } from './usage/SessionsCard.js';
import { usagesOf } from '@beluga/agent/usage.js';
import type { AppState } from '@beluga/core/store.js';
import { FriendsDictation } from './usage/FriendsDictation.js';
import { Leaderboard } from './usage/Leaderboard.js';
import { StatsSection } from './usage/StatsSection.js';
import { YourCard } from './usage/YourCard.js';
import { Chapter } from './usage/parts.js';
import { useLeaderboard } from './usage/use-leaderboard.js';
import { useStats } from './usage/use-stats.js';
import { StorageCard } from './usage/StorageCard.js';
import { type SortKey, cleanups, projectRows } from './usage/usage-model.js';
import s from './usage/usage.module.css';

const SORT_KEY = 'beluga.usage.sort';
const isSort = (v: unknown): v is SortKey => v === 'size' || v === 'tokens' || v === 'recent';

/** The breakdown's order, remembered in this window between visits. */
function useSort(): [SortKey, (s: SortKey) => void] {
  const [sort, setSort] = useState<SortKey>(() => {
    try {
      const saved = localStorage.getItem(SORT_KEY);
      return isSort(saved) ? saved : 'size';
    } catch {
      return 'size';
    }
  });
  const choose = useCallback((next: SortKey) => {
    setSort(next);
    try {
      localStorage.setItem(SORT_KEY, next);
    } catch {
      // Private mode: it's only remembered until the window closes.
    }
  }, []);
  return [sort, choose];
}

/** Measures every folder when the view opens (and on request); `measuring` while it runs. */
function useMeasure(): { measuring: boolean; measure: () => void } {
  const api = useApi();
  const { client } = useBeluga();
  const [measuring, setMeasuring] = useState(true);
  const measure = useCallback(() => {
    setMeasuring(true);
    api.workbench
      .measureDisk()
      .catch((err: unknown) => toast(client, `Couldn’t measure disk space: ${err instanceof Error ? err.message : String(err)}`, 'warn'))
      .finally(() => setMeasuring(false));
  }, [api, client]);
  useEffect(measure, [measure]);
  return { measuring, measure };
}

/** The windows your plans report now: a 5-hour session, a week (an API key or a plan without limits: none). */
function planLimits(state: AppState): PlanLimit[] {
  const me = state.peers.find((p) => p.peerId === (state.self?.peerId ?? state.selfId)) ?? state.self;
  return usagesOf(me).flatMap((u) => [...(u.fiveHour ? [{ runtime: u.agent.runtime, kind: 'session' as const }] : []), ...(u.week ? [{ runtime: u.agent.runtime, kind: 'week' as const }] : [])]);
}

/**
 * Usage: your Claude plan's limits (and friends'), what Claude used this week, what connected
 * projects earned (Stripe), your stats (prompts, agent time, worktrees, PRs, by project or agent), the
 * leaderboard with your friends, how long each of you dictated, and the disk your worktrees take, by project; then every project and worktree side by side, with what
 * can be put away to free space.
 */
export function UsageView() {
  const actions = useActions();
  const state = useApp((st) => st);
  const projects = useProjectsState();
  const [sort, setSort] = useSort();
  const { measuring, measure } = useMeasure();
  const got = useStats();
  const board = useLeaderboard();
  const now = Date.now();
  const rows = projectRows(state, sort);
  // Sizes known: the first measurement came back (or there was one from before).
  const measured = !measuring || rows.some((p) => p.rows.some((r) => r.disk !== undefined));
  if (!state.projects.some((p) => p.root) && !rows.length) {
    // Beluga just started and is still finding your projects: say that, not "add your projects".
    if (stillLoading(projects)) return <ProjectsLoading icon="gauge" pending={projects === 'pending'} />;
    return (
      <Empty
        icon="gauge"
        title="Nothing to measure yet"
        detail="Add your projects: the disk their worktrees take and what your agent uses in them show up here."
        action={
          <EmptyActions>
            <Button size="small" variant="primary" icon="plus" onClick={() => actions.run({ type: 'add_project' })}>
              Add Projects…
            </Button>
          </EmptyActions>
        }
      />
    );
  }
  return (
    <div className={s.page}>
      <div className={s.inner}>
        {got.stats ? <YourCard state={state} stats={got.stats} now={got.at} /> : <div className={s.heroWait} aria-hidden />}
        <Chapter title="Right now" sub="Your plans and how much is left, your agents this week, and what your projects earned.">
          <div className={s.summaryFit}>
            <div className={s.summary}>
              <PlanCard state={state} now={now} stats={got.stats} />
              <ActivityCard state={state} now={now} />
              <SessionsCard windows={got.stats?.plan ?? []} limits={planLimits(state)} now={got.at} />
              <EarningsSummaryCard />
            </div>
          </div>
        </Chapter>
        <StatsSection state={state} got={got} />
        <Leaderboard got={board} />
        <FriendsDictation got={board} />
        <Chapter title="Your disk" sub="The room your worktrees take, what’s safe to put away, and every project side by side.">
          <StorageCard rows={rows} measuring={measuring} measured={measured} onMeasure={measure} />
          {measured ? <CleanupCard items={cleanups(state, rows, now)} state={state} onDone={measure} /> : null}
          <Breakdown state={state} rows={rows} sort={sort} onSort={setSort} measured={measured} now={now} />
        </Chapter>
      </div>
    </div>
  );
}
