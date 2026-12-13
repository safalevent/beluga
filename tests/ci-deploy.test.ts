import { describe, expect, it } from 'vitest';
import { type GhDeployment, timeLeft, typicalDuration, withEstimate, deployLive, deployOf, deployWords, investigateDeployPrompt, jobWords, stageName, checkKey, withUncounted } from '../src/core/ci/deploy.js';
import { GitHubCi } from '../src/core/ci/ci.js';
import { demoCiSource } from '../src/core/ci/demo.js';
import { parseDeployment } from '../src/core/ci/gh.js';
import type { GhJob, GhRun } from '../src/core/ci/model.js';
import { parsePr } from '../src/workspaces/pr.js';
import type { GitHubRepo } from '../src/workspaces/github.js';

const repo: GitHubRepo = { host: 'github.com', owner: 'acme', repo: 'api', url: 'https://github.com/acme/api' };
const SHA = 'abc1234def5678abc1234def5678abc1234def56';

const run = (id: number, over: Partial<GhRun> = {}): GhRun => ({ id, workflow: 'Deploy', path: '.github/workflows/deploy.yml', title: 'Merge', number: 1, attempt: 1, event: 'push', status: 'in_progress', branch: 'main', sha: SHA, prs: [], url: `https://github.com/acme/api/actions/runs/${id}`, createdAt: 1000, startedAt: 1000, updatedAt: 1000, ...over });
const job = (id: number, name: string, status: GhJob['status'], conclusion?: GhJob['conclusion'], startedAt?: number, over: Partial<GhJob> = {}): GhJob => ({ id, name, status, ...(conclusion ? { conclusion } : {}), ...(startedAt ? { startedAt, ...(status === 'completed' ? { completedAt: startedAt + 500 } : {}) } : {}), url: `https://github.com/acme/api/actions/runs/1/job/${id}`, steps: [], ...over });

describe('the deploy after a merge', () => {
  it('names a stage by its reusable workflow’s caller, or the job without its matrix', () => {
    expect(stageName('test / cloud')).toBe('test');
    expect(stageName('test / … / mark')).toBe('test');
    expect(stageName('test (ubuntu-latest, 20)')).toBe('test');
    expect(stageName('Build image')).toBe('Build image');
    expect(jobWords('build / Build image')).toBe('Build image');
    expect(jobWords('test / platform-tests (ios, 17)')).toBe('platform-tests');
  });

  it('is nothing when no run ran on the merge commit (pull-request runs ran before it)', () => {
    expect(deployOf(SHA, [])).toBeUndefined();
    expect(deployOf(SHA, [{ run: run(1, { event: 'pull_request' }), jobs: [job(1, 'lint', 'completed', 'success', 10)] }])).toBeUndefined();
  });

  it('folds a big pipeline into stages in the order they ran, and counts its jobs', () => {
    const d = deployOf(SHA, [
      {
        run: run(1),
        jobs: [
          job(1, 'Resolve commits', 'completed', 'success', 100),
          job(2, 'test / public-ref', 'completed', 'success', 200),
          job(3, 'test / cloud', 'in_progress', undefined, 300),
          job(4, 'build / Build image', 'in_progress', undefined, 250),
          job(5, 'infra / infra_apply', 'queued'),
          job(6, 'apply / app', 'queued'),
        ],
      },
    ])!;
    expect(d.stages.map((s) => s.name)).toEqual(['Resolve commits', 'test', 'build', 'infra', 'apply']);
    expect(d.stages[1]!.jobs).toHaveLength(2);
    expect(d.stages[1]!.tone).toBe('running');
    expect(d.phase).toBe('running');
    expect(deployLive(d)).toBe(true);
    expect([d.done, d.total]).toEqual([2, 6]);
    // The one line: what runs furthest along.
    expect(d.headline).toBe('cloud');
    expect(d.stages[d.current]!.name).toBe('test');
    expect(d.deploys).toBe(true);
    expect(deployWords(d)).toBe('Deploying');
  });

  it('a failure wins: the phase, the stage to look at and the line name it', () => {
    const d = deployOf(SHA, [{ run: run(1, { status: 'completed', conclusion: 'failure' }), jobs: [job(1, 'build', 'completed', 'success', 100), job(2, 'deploy', 'completed', 'failure', 200, { steps: [{ number: 1, name: 'Wait for healthy', status: 'completed', conclusion: 'failure' }] }), job(3, 'smoke', 'completed', 'skipped', 300)] }])!;
    expect(d.phase).toBe('failed');
    expect(d.stages[d.current]!.name).toBe('deploy');
    expect(d.headline).toBe('deploy');
    expect(deployWords(d)).toBe('Deploy failed');
    expect(d.finishedAt).toBe(800);
  });

  it('calls it main’s checks when nothing in it deploys', () => {
    const d = deployOf(SHA, [{ run: run(1, { workflow: 'CI', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success' }), jobs: [job(1, 'lint', 'completed', 'success', 100)] }])!;
    expect(d.deploys).toBe(false);
    expect(deployWords(d)).toBe('Main passed');
  });

  it('adds an outside service’s deployment as a stage, and where it runs once it’s live', () => {
    const vercel: GhDeployment = { id: 9, environment: 'Production', creator: 'vercel[bot]', state: 'success', envUrl: 'https://api.example.com', createdAt: 900, updatedAt: 1500 };
    const actions: GhDeployment = { id: 10, environment: 'production', creator: 'github-actions[bot]', state: 'success', createdAt: 900, updatedAt: 1500 };
    const d = deployOf(SHA, [{ run: run(1, { workflow: 'CI', status: 'completed', conclusion: 'success' }), jobs: [job(1, 'lint', 'completed', 'success', 100)] }], [vercel, actions])!;
    expect(d.stages.map((s) => s.name)).toEqual(['lint', 'Production']);
    expect(d.phase).toBe('deployed');
    expect(d.liveUrl).toBe('https://api.example.com');
    expect(d.deploys).toBe(true);
  });

  it('asks the agent with what failed, where, and how to fix it without touching main', () => {
    const d = deployOf(SHA, [{ run: run(42, { status: 'completed', conclusion: 'failure' }), jobs: [job(7, 'deploy', 'completed', 'failure', 200, { steps: [{ number: 2, name: 'Wait for healthy', status: 'completed', conclusion: 'failure' }] })] }])!;
    const prompt = investigateDeployPrompt({ pr: { number: 727, url: 'https://github.com/acme/api/pull/727' }, into: 'main', deploy: d, repo });
    expect(prompt).toContain('Pull request #727');
    expect(prompt).toContain('abc1234def56');
    expect(prompt).toContain('deploy at step “Wait for healthy” (job 7');
    expect(prompt).toContain('Deploy run 42: https://github.com/acme/api/actions/runs/42');
    expect(prompt).toContain('--log-failed -R acme/api');
    expect(prompt).toContain('Never push to main directly');
  });
});

describe('reading it from GitHub', () => {
  it('reads a deployment and its latest status', () => {
    const d = parseDeployment({ id: 3, environment: 'Production', creator: { login: 'vercel[bot]' }, created_at: '2026-12-11T10:00:00Z' }, [{ state: 'success', environment_url: 'https://x.vercel.app', log_url: 'https://vercel.com/x/logs', updated_at: '2026-12-11T10:02:00Z' }]);
    expect(d).toMatchObject({ id: 3, environment: 'Production', creator: 'vercel[bot]', state: 'success', envUrl: 'https://x.vercel.app', logUrl: 'https://vercel.com/x/logs' });
    expect(d!.updatedAt - d!.createdAt).toBe(120_000);
    expect(parseDeployment({ id: 4 }, [])!.state).toBe('pending');
    expect(parseDeployment(null, [])).toBeUndefined();
  });

  it('keeps a merged pull request’s merge commit', () => {
    const pr = parsePr(JSON.stringify({ number: 727, url: 'u', state: 'MERGED', title: 't', mergedAt: '2026-12-11T10:00:00Z', mergeCommit: { oid: SHA } }));
    expect(pr?.mergeCommit).toBe(SHA);
    expect(parsePr(JSON.stringify({ number: 8, url: 'u', state: 'OPEN', title: 't', mergeCommit: { oid: SHA } }))?.mergeCommit).toBeUndefined();
  });

  it('plays a deploy in the demo, and one whose commit starts with f fails', async () => {
    const store = { getState: () => ({ projects: [{ id: 'p', root: '/nowhere', name: 'api' }] }) } as never;
    let t = 1_000_000;
    const ci = new GitHubCi({ store, repoOf: async () => repo, ghReady: async () => true, source: demoCiSource(() => t), localFiles: false, now: () => t });
    const first = await ci.deploy('p', SHA);
    expect(first.kind === 'github' && first.deploy?.phase).toBe('running');
    t += 5 * 60_000;
    const done = await ci.deploy('p', SHA, true);
    expect(done.kind === 'github' && done.deploy?.phase).toBe('deployed');
    expect(done.kind === 'github' && done.deploy?.liveUrl).toBe('https://api.example.com');
    const bad = 'f'.repeat(40);
    await ci.deploy('p', bad);
    t += 5 * 60_000;
    const failed = await ci.deploy('p', bad, true);
    expect(failed.kind === 'github' && failed.deploy?.phase).toBe('failed');
    expect(failed.kind === 'github' && failed.deploy?.headline).toBe('deploy');
  });
});

describe('how long it usually takes', () => {
  const done = (id: number, secs: number, conclusion: GhRun['conclusion'] = 'success'): GhRun => run(id, { status: 'completed', conclusion, startedAt: 0, updatedAt: secs * 1000 });

  it('is the median of the last runs that passed: one slow run doesn’t move it', () => {
    expect(typicalDuration([done(1, 60), done(2, 70), done(3, 900), done(4, 65), done(5, 30, 'failure')])).toEqual({ ms: 67_500, count: 4 });
    expect(typicalDuration([done(1, 60), done(2, 70), done(3, 900)])).toEqual({ ms: 70_000, count: 3 });
    // Only the newest n count.
    expect(typicalDuration([done(1, 10), done(2, 20), done(3, 999)], 2)).toEqual({ ms: 15_000, count: 2 });
    // One run is no guide.
    expect(typicalDuration([done(1, 60)])).toBeUndefined();
  });

  it('says what’s left from each run’s start plus its usual time, and when it runs late', () => {
    const d = deployOf(SHA, [{ run: run(1, { startedAt: 10_000 }), jobs: [job(1, 'deploy', 'in_progress', undefined, 10_000)] }])!;
    const est = withEstimate(d, new Map([[1, { ms: 240_000, count: 10 }]]));
    expect(est).toMatchObject({ expectedAt: 250_000, typicalMs: 240_000, basedOn: 10 });
    expect(timeLeft(est, 70_000)).toEqual({ words: '~3m', over: false });
    expect(timeLeft(est, 220_000)).toEqual({ words: '<1m', over: false });
    expect(timeLeft(est, 300_000)).toEqual({ words: 'longer than usual', over: true });
    expect(timeLeft({ ...est, phase: 'deployed' }, 70_000)).toBeUndefined();
    expect(withEstimate(d, new Map())).toBe(d);
  });

  it('works out a workflow’s usual time once, not on every look', async () => {
    const store = { getState: () => ({ projects: [{ id: 'p', root: '/nowhere', name: 'api' }] }) } as never;
    let t = 1_000_000;
    const src = demoCiSource(() => t);
    let lists = 0;
    const counted = { ...src, runs: (...a: Parameters<typeof src.runs>) => (lists++, src.runs(...a)) };
    const ci = new GitHubCi({ store, repoOf: async () => repo, ghReady: async () => true, source: counted, localFiles: false, now: () => t });
    const first = await ci.deploy('p', SHA);
    expect(first.kind === 'github' && first.deploy?.basedOn).toBe(3);
    expect(first.kind === 'github' && first.deploy?.typicalMs).toBeGreaterThan(60_000);
    t += 5_000;
    await ci.deploy('p', SHA, true);
    t += 5_000;
    await ci.deploy('p', SHA, true);
    expect(lists).toBe(1);
  });
});


describe('a check that doesn’t count', () => {
  // The deploy passed; a docs check in another workflow failed (as Markdown links does).
  const pipeline = () =>
    deployOf(SHA, [
      { run: run(1, { status: 'completed', conclusion: 'success' }), jobs: [job(1, 'build', 'completed', 'success', 100), job(2, 'deploy', 'completed', 'success', 200)] },
      { run: run(2, { workflow: 'Markdown links', path: '.github/workflows/links.yml', status: 'completed', conclusion: 'failure' }), jobs: [job(3, 'links', 'completed', 'failure', 150)] },
    ])!;

  it('fails the deploy until you say not to count it', () => {
    const d = pipeline();
    expect(d.phase).toBe('failed');
    expect(checkKey(d.stages[d.current]!)).toBe('Markdown links › links');
    const yours = withUncounted(d, ['Markdown links › links']);
    expect(yours.phase).toBe('deployed');
    expect(deployWords(yours)).toBe('Deployed');
    expect(yours.stages.find((st) => st.name === 'links')!.uncounted).toBe('yours');
    expect(yours.headline).toBe('deploy');
    expect(yours.finishedAt).toBeDefined();
    // Still counted as a job done, never hidden.
    expect([yours.done, yours.total]).toEqual([3, 3]);
  });

  it('counts again once taken off the list, and leaves other projects’ names alone', () => {
    const yours = withUncounted(pipeline(), ['Markdown links › links']);
    expect(withUncounted(yours, []).phase).toBe('failed');
    expect(withUncounted(pipeline(), ['Other › links']).phase).toBe('failed');
    expect(withUncounted(pipeline(), undefined)).toEqual(pipeline());
  });

  it('a check you don’t count still waits for the rest while they run', () => {
    const d = deployOf(SHA, [
      { run: run(1), jobs: [job(1, 'build', 'in_progress', undefined, 100)] },
      { run: run(2, { workflow: 'Markdown links', status: 'completed', conclusion: 'failure' }), jobs: [job(3, 'links', 'completed', 'failure', 150)] },
    ])!;
    const yours = withUncounted(d, ['Markdown links › links']);
    expect(yours.phase).toBe('running');
    expect(yours.stages[yours.current]!.name).toBe('build');
    expect(yours.headline).toBe('build');
  });

  it('a job allowed to fail (its run passed: continue-on-error) never fails the deploy', () => {
    const d = deployOf(SHA, [{ run: run(1, { status: 'completed', conclusion: 'success' }), jobs: [job(1, 'deploy', 'completed', 'success', 100), job(2, 'links', 'completed', 'failure', 200)] }])!;
    expect(d.phase).toBe('deployed');
    expect(d.stages.find((st) => st.name === 'links')!.uncounted).toBe('allowed');
    // Your list doesn't change what the workflow allows.
    expect(withUncounted(d, ['Deploy › links']).stages.find((st) => st.name === 'links')!.uncounted).toBe('allowed');
  });

  it('Investigate Deploy asks only about the failures that count', () => {
    const both = deployOf(SHA, [
      { run: run(1, { status: 'completed', conclusion: 'failure' }), jobs: [job(1, 'deploy', 'completed', 'failure', 100)] },
      { run: run(2, { workflow: 'Markdown links', status: 'completed', conclusion: 'failure' }), jobs: [job(3, 'links', 'completed', 'failure', 150)] },
    ])!;
    const prompt = investigateDeployPrompt({ pr: { number: 7, url: 'https://github.com/acme/api/pull/7' }, into: 'main', deploy: withUncounted(both, ['Markdown links › links']) });
    expect(prompt).toContain('Deploy › deploy');
    expect(prompt).not.toContain('Markdown links › links');
  });
});
