import { describe, expect, it } from 'vitest';
import { deployOf, deployWords, checkKey, withUncounted } from '../src/core/ci/deploy.js';
import { parseDeployment } from '../src/core/ci/gh.js';
import type { GhJob, GhRun } from '../src/core/ci/model.js';
const SHA = 'abc1234def5678abc1234def5678abc1234def56';

const run = (id: number, over: Partial<GhRun> = {}): GhRun => ({ id, workflow: 'Deploy', path: '.github/workflows/deploy.yml', title: 'Merge', number: 1, attempt: 1, event: 'push', status: 'in_progress', branch: 'main', sha: SHA, prs: [], url: `https://github.com/acme/api/actions/runs/${id}`, createdAt: 1000, startedAt: 1000, updatedAt: 1000, ...over });
const job = (id: number, name: string, status: GhJob['status'], conclusion?: GhJob['conclusion'], startedAt?: number, over: Partial<GhJob> = {}): GhJob => ({ id, name, status, ...(conclusion ? { conclusion } : {}), ...(startedAt ? { startedAt, ...(status === 'completed' ? { completedAt: startedAt + 500 } : {}) } : {}), url: `https://github.com/acme/api/actions/runs/1/job/${id}`, steps: [], ...over });

describe('the deploy after a merge', () => {
  it('is nothing when no run ran on the merge commit (pull-request runs ran before it)', () => {
    expect(deployOf(SHA, [])).toBeUndefined();
    expect(deployOf(SHA, [{ run: run(1, { event: 'pull_request' }), jobs: [job(1, 'lint', 'completed', 'success', 10)] }])).toBeUndefined();
  });

  it('a failure wins: the phase, the stage to look at and the line name it', () => {
    const d = deployOf(SHA, [{ run: run(1, { status: 'completed', conclusion: 'failure' }), jobs: [job(1, 'build', 'completed', 'success', 100), job(2, 'deploy', 'completed', 'failure', 200, { steps: [{ number: 1, name: 'Wait for healthy', status: 'completed', conclusion: 'failure' }] }), job(3, 'smoke', 'completed', 'skipped', 300)] }])!;
    expect(d.phase).toBe('failed');
    expect(d.stages[d.current]!.name).toBe('deploy');
    expect(d.headline).toBe('deploy');
    expect(deployWords(d)).toBe('Deploy failed');
    expect(d.finishedAt).toBe(800);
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

  it('a job allowed to fail (its run passed: continue-on-error) never fails the deploy', () => {
    const d = deployOf(SHA, [{ run: run(1, { status: 'completed', conclusion: 'success' }), jobs: [job(1, 'deploy', 'completed', 'success', 100), job(2, 'links', 'completed', 'failure', 200)] }])!;
    expect(d.phase).toBe('deployed');
    expect(d.stages.find((st) => st.name === 'links')!.uncounted).toBe('allowed');
    // Your list doesn't change what the workflow allows.
    expect(withUncounted(d, ['Deploy › links']).stages.find((st) => st.name === 'links')!.uncounted).toBe('allowed');
  });
});
