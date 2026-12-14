import { type DeployList, investigateDeployPrompt, withUncounted } from '../core/ci/deploy.js';
import { needAfterDeploy, needCi } from '../core/ci/registry.js';
import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `ci.*` method does (see ci-api.ts): gh runs as you. */

type CiMethod = Extract<Method, `ci.${string}`>;
type CiHandlers = { readonly [M in CiMethod]: (s: Session, ...args: Args<M>) => unknown };

/** The deploy with the checks you said not to count, in that project, set apart (core/ci/deploy.ts withUncounted). */
function counted(s: Session, projectId: string, list: DeployList): DeployList {
  if (list.kind !== 'github' || !list.deploy) return list;
  const state = s.store.getState();
  const name = state.projects.find((p) => p.id === projectId)?.name;
  return { ...list, deploy: withUncounted(list.deploy, name ? state.prefs.uncountedChecks?.[name] : undefined) };
}

/**
 * A worktree whose merge's deploy failed: what failed is read again (fresh), and its agent gets a
 * prompt naming the failed jobs, their runs and the merge commit, in the worktree's conversation.
 */
async function investigateDeploy(s: Session, wsId: string): Promise<{ readonly ok: boolean; readonly message: string }> {
  const state = s.store.getState();
  const ws = state.projects.flatMap((p) => p.workspaces).find((w) => w.id === wsId);
  const pr = state.prs[wsId];
  if (!ws || ws.kind !== 'worktree') return { ok: false, message: 'That worktree is gone' };
  if (pr?.state !== 'MERGED' || !pr.mergeCommit) return { ok: false, message: 'Its pull request hasn’t merged on GitHub, so there’s no deploy to look at' };
  const list = counted(s, ws.projectId, await needCi(s).deploy(ws.projectId, pr.mergeCommit, true));
  if (list.kind !== 'github' || !list.deploy) return { ok: false, message: list.kind === 'error' ? list.message : 'GitHub has no runs on the merge commit' };
  if (list.deploy.phase !== 'failed') return { ok: false, message: 'Nothing that counts failed in that deploy' };
  const project = state.projects.find((p) => p.id === ws.projectId);
  const into = (ws.base ?? project?.base ?? 'main').replace(/^origin\//, '');
  const prompt = investigateDeployPrompt({ pr, into, deploy: list.deploy, repo: list.repo });
  s.workspaces?.open(wsId);
  const what = list.deploy.deploys ? 'deploy' : `checks on ${into}`;
  s.askOwnClaude(prompt, `ws:${wsId}`, false, `Find out why the ${what} after PR #${pr.number} failed${list.deploy.headline ? ` (${list.deploy.headline})` : ''}, and fix it`);
  return { ok: true, message: `Your agent is looking into the failed ${what}` };
}

export const CI_HANDLERS = {
  'ci.runs': (s, projectId, query) => needCi(s).list(projectId, query ?? {}),
  'ci.run': (s, projectId, id, opts) => needCi(s).get(projectId, id, opts?.force ?? false),
  'ci.workflows': (s, projectId, opts) => needCi(s).workflows(projectId, opts?.force ?? false),
  'ci.log': (s, projectId, id) => needCi(s).log(projectId, id),
  'ci.rerun': (s, projectId, id, opts) => needCi(s).rerun(projectId, id, opts?.failed ?? false),
  'ci.cancel': (s, projectId, id) => needCi(s).cancel(projectId, id),
  'ci.deploy': async (s, projectId, sha, opts) => counted(s, projectId, await needCi(s).deploy(projectId, sha.toLowerCase(), opts?.force ?? false)),
  'ci.investigateDeploy': (s, wsId) => investigateDeploy(s, wsId),
  'ci.afterDeploy': (s, wsId, then) => needAfterDeploy(s).want(wsId, then ?? undefined),
} satisfies CiHandlers;
