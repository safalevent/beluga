import type { Deploy, DeployList } from '@beluga/core/ci/deploy.js';
import { deployLive } from '@beluga/core/ci/deploy.js';
import type { PullRequest } from '@beluga/core/work-store.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { useApi, useApp } from '../lib/beluga.js';
import { usePolled } from '../ci/use-ci.js';

/** Soon after a merge, nothing ran yet: GitHub starts the runs a moment later, so look often. */
const FRESH_MS = 15 * 60_000;

/** How long until asking again: every few seconds while it runs, now and then once it's done. */
export function deployEvery(list: DeployList, mergedAt: number | undefined, now = Date.now()): number {
  if (list.kind !== 'github') return 120_000;
  if (!list.deploy) return mergedAt !== undefined && now - mergedAt < FRESH_MS ? 6_000 : 5 * 60_000;
  return deployLive(list.deploy) ? 4_000 : 5 * 60_000;
}

export interface DeployView {
  readonly deploy?: Deploy;
  readonly projectId?: string;
  readonly pr?: PullRequest;
  readonly refresh: () => void;
}

/**
 * What ran after a worktree's pull request merged (core/ci/deploy.ts), kept current while the
 * window shows. Nothing for a worktree whose pull request isn't merged, or one GitHub gave no merge
 * commit for (another host, a PR Beluga marked merged a moment before GitHub said so).
 */
export function useDeploy(wsId: string | undefined): DeployView {
  const picked = useApp(
    (st) => {
      const ws = wsId ? findWorkspace(st.projects, wsId) : undefined;
      const pr = wsId ? st.prs[wsId] : undefined;
      return ws?.kind === 'worktree' && !ws.archived && pr?.state === 'MERGED' && pr.mergeCommit ? { projectId: ws.projectId, pr } : undefined;
    },
    (a, b) => a?.projectId === b?.projectId && a?.pr === b?.pr,
  );
  return useDeployOf(picked);
}

/** What ran after `of`'s merge, in its project: a worktree's pull request, or one a chat works on. */
export function useDeployOf(of: { readonly projectId: string; readonly pr: PullRequest } | undefined): DeployView {
  const api = useApi();
  const picked = of?.pr.state === 'MERGED' && of.pr.mergeCommit ? of : undefined;
  const sha = picked?.pr.mergeCommit;
  const key = picked && sha ? `${picked.projectId}\0${sha}` : '';
  const ask = picked && sha ? (force: boolean) => api.ci.deploy(picked.projectId, sha, force ? { force: true } : undefined) : undefined;
  const { data, poke } = usePolled<DeployList>(key, ask, (l) => deployEvery(l, picked?.pr.mergedAt), 'ci.deploy');
  const deploy = key && data?.kind === 'github' ? data.deploy : undefined;
  return { ...(deploy ? { deploy } : {}), ...(picked ? { projectId: picked.projectId, pr: picked.pr } : {}), refresh: poke };
}
