import { describe, expect, it, vi } from 'vitest';
import { AfterDeployWatch, GIVE_UP_MS, NOTHING_RAN_MS, type AfterDeployDeps } from '../src/core/ci/after-deploy.js';
import type { Deploy, DeployList, DeployPhase, DeployStage } from '../src/core/ci/deploy.js';
import { type DeployedMark, type Store, deployedText } from '../src/core/store.js';
import type { AfterDeploy, DeleteLoss, Workspace } from '../src/workspaces/types.js';

const SHA = 'abc1234def5678';

const stage = (name: string, tone: DeployStage['tone'], over: Partial<DeployStage> = {}): DeployStage => ({ id: name, name, kind: 'job', tone, jobs: [], url: `https://github.com/acme/api/actions/job/${name}`, ...over });
const deployOf = (phase: DeployPhase, stages: DeployStage[] = [stage('deploy', phase === 'failed' ? 'failed' : 'passed')], over: Partial<Deploy> = {}): DeployList => ({
  kind: 'github',
  repo: { host: 'github.com', owner: 'acme', repo: 'api', url: 'https://github.com/acme/api' },
  fetchedAt: 0,
  deploy: { sha: SHA, phase, deploys: true, stages, current: 0, runs: [], startedAt: 0, done: 1, total: 1, ...over },
});

interface Rig {
  readonly watch: AfterDeployWatch;
  readonly ws: () => Workspace;
  readonly said: Array<{ text: string; deployed?: DeployedMark; level?: string; id?: string }>;
  readonly archive: ReturnType<typeof vi.fn>;
  readonly remove: ReturnType<typeof vi.fn>;
  readonly toast: ReturnType<typeof vi.fn>;
  setDeploy(list: DeployList): void;
  setNow(ms: number): void;
}

function rig(opts: { wish?: AfterDeploy['then']; loss?: DeleteLoss | 'unknown'; merged?: boolean } = {}): Rig {
  let now = 1_000;
  let record: Workspace = { id: 'w1', name: 'add-auth', kind: 'worktree', projectId: 'p1', path: '/x', branch: 'add-auth', base: 'origin/main', external: false, ...(opts.wish ? { afterDeploy: { then: opts.wish, sha: SHA, since: now } } : {}) } as unknown as Workspace;
  let list: DeployList = deployOf('running', [stage('deploy', 'running')]);
  const said: Rig['said'] = [];
  const prs = { w1: { number: 12, url: 'https://github.com/acme/api/pull/12', state: opts.merged === false ? 'OPEN' : 'MERGED', mergeCommit: SHA } };
  const store = { getState: () => ({ prs }), dispatch: (a: { text: string; deployed?: DeployedMark; level?: string; id?: string }) => void said.push(a) } as unknown as Store;
  const archive = vi.fn(async () => true);
  const remove = vi.fn(async () => true);
  const toast = vi.fn();
  const deps: AfterDeployDeps = {
    store,
    worktrees: () => [record],
    find: (id) => (id === record.id ? record : undefined),
    deploy: async () => list,
    setWish: (_id, wish) => {
      const { afterDeploy: _old, ...rest } = record as Workspace & { afterDeploy?: AfterDeploy };
      record = (wish ? { ...rest, afterDeploy: wish } : rest) as Workspace;
    },
    refresh: () => undefined,
    archive,
    remove,
    deleteLoss: async () => {
      if (opts.loss === 'unknown') throw new Error('git said no');
      return opts.loss ?? { files: 0, unpushed: 0 };
    },
    ensureLoaded: () => undefined,
    toast,
    now: () => now,
  };
  return { watch: new AfterDeployWatch(deps), ws: () => record, said, archive, remove, toast, setDeploy: (l) => (list = l), setNow: (ms) => (now = ms) };
}

describe('Archive or Delete ▸ When the Deploy Succeeds', () => {
  it('keeps the wish on the worktree, and only for a merged pull request', async () => {
    const r = rig();
    expect((await r.watch.want('w1', 'archive')).ok).toBe(true);
    expect(r.ws().afterDeploy).toMatchObject({ then: 'archive', sha: SHA });
    const open = rig({ merged: false });
    expect((await open.watch.want('w1', 'delete')).ok).toBe(false);
    expect(open.ws().afterDeploy).toBeUndefined();
  });

  it('waits while the deploy runs, then archives once it passes', async () => {
    const r = rig({ wish: 'archive' });
    await r.watch.tick();
    expect(r.archive).not.toHaveBeenCalled();
    expect(r.ws().afterDeploy).toBeDefined();
    r.setDeploy(deployOf('deployed', undefined, { liveUrl: 'https://api.acme.dev' }));
    await r.watch.tick();
    expect(r.archive).toHaveBeenCalledWith('w1');
    expect(r.ws().afterDeploy).toBeUndefined();
    expect(r.said[0]?.deployed).toMatchObject({ phase: 'deployed', then: 'archive', number: 12, link: 'https://api.acme.dev' });
    expect(r.said[0]?.id).toBe(`deploy:${SHA}`);
  });

  it('deletes once it passes, but archives instead when deleting would lose work', async () => {
    const clean = rig({ wish: 'delete' });
    clean.setDeploy(deployOf('deployed'));
    await clean.watch.tick();
    expect(clean.remove).toHaveBeenCalledWith('w1');

    const dirty = rig({ wish: 'delete', loss: { files: 2, unpushed: 1 } });
    dirty.setDeploy(deployOf('deployed'));
    await dirty.watch.tick();
    expect(dirty.remove).not.toHaveBeenCalled();
    expect(dirty.archive).toHaveBeenCalledWith('w1');
    expect(dirty.said[0]?.text).toContain('archived instead of deleted: it has 2 uncommitted files and 1 commit pushed nowhere');

    const unknown = rig({ wish: 'delete', loss: 'unknown' });
    unknown.setDeploy(deployOf('deployed'));
    await unknown.watch.tick();
    expect(unknown.remove).not.toHaveBeenCalled();
    expect(unknown.archive).toHaveBeenCalled();
  });

  it('keeps the worktree when the deploy fails, and says what failed in its chat', async () => {
    const r = rig({ wish: 'delete' });
    r.setDeploy(deployOf('failed', [stage('build', 'passed'), stage('deploy', 'failed'), stage('lint', 'failed', { uncounted: 'yours' })]));
    await r.watch.tick();
    expect(r.remove).not.toHaveBeenCalled();
    expect(r.archive).not.toHaveBeenCalled();
    expect(r.ws().afterDeploy).toBeUndefined();
    expect(r.said[0]?.level).toBe('error');
    expect(r.said[0]?.deployed).toMatchObject({ phase: 'failed', failed: ['deploy'], then: 'delete', link: 'https://github.com/acme/api/actions/job/deploy' });
    expect(r.said[0]?.text).toBe('The deploy after PR #12 failed: deploy. This worktree stays, so it isn’t deleted.');
    expect(r.toast).toHaveBeenCalledWith(expect.stringContaining('failed'), 'error');
  });

  it('keeps it when the deploy was cancelled', async () => {
    const r = rig({ wish: 'archive' });
    r.setDeploy(deployOf('cancelled'));
    await r.watch.tick();
    expect(r.archive).not.toHaveBeenCalled();
    expect(r.said[0]?.deployed?.phase).toBe('cancelled');
  });

  it('stops waiting when nothing ran for a while, or a deploy never ends', async () => {
    const none = rig({ wish: 'archive' });
    none.setDeploy({ kind: 'github', repo: { host: 'github.com', owner: 'acme', repo: 'api', url: '' }, fetchedAt: 0 });
    await none.watch.tick();
    expect(none.ws().afterDeploy).toBeDefined();
    none.setNow(1_000 + NOTHING_RAN_MS + 1);
    await none.watch.tick();
    expect(none.ws().afterDeploy).toBeUndefined();
    expect(none.said[0]?.deployed?.phase).toBe('missing');
    expect(none.archive).not.toHaveBeenCalled();

    const stuck = rig({ wish: 'archive' });
    stuck.setNow(1_000 + GIVE_UP_MS + 1);
    await stuck.watch.tick();
    expect(stuck.ws().afterDeploy).toBeUndefined();
    expect(stuck.archive).not.toHaveBeenCalled();
  });

  it('cancels the wait (Don’t Wait)', async () => {
    const r = rig({ wish: 'archive' });
    expect((await r.watch.want('w1', undefined)).ok).toBe(true);
    expect(r.ws().afterDeploy).toBeUndefined();
  });

  it('says it in words for the phone', () => {
    expect(deployedText({ number: 7, into: 'main', phase: 'deployed', deploys: true, then: 'archive' })).toBe('The deploy after PR #7 passed, so this worktree is archived.');
    expect(deployedText({ number: 7, into: 'main', phase: 'failed', deploys: false })).toBe('The checks on main after PR #7 failed.');
  });
});
