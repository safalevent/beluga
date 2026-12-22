import { describe, expect, it } from 'vitest';
import { logTail, parseJobs, parseRuns } from '../src/core/ci/gh.js';
import { GitHubCi, LIVE_TTL_MS } from '../src/core/ci/ci.js';
import { demoCiSource } from '../src/core/ci/demo.js';
import { runTone } from '../src/core/ci/model.js';
import { jobsOf, readWorkflow, toneOf, workflowGraph } from '../src/core/ci/workflow-graph.js';
import type { GhJob } from '../src/core/ci/model.js';
import type { GitHubRepo } from '../src/workspaces/github.js';

const repo: GitHubRepo = { host: 'github.com', owner: 'acme', repo: 'api', url: 'https://github.com/acme/api' };

const RUN = {
  id: 77,
  name: 'CI',
  path: '.github/workflows/ci.yml@refs/heads/main',
  display_title: 'Fix the login',
  run_number: 12,
  run_attempt: 2,
  event: 'pull_request',
  status: 'completed',
  conclusion: 'failure',
  head_branch: 'fix/login',
  head_sha: 'abc1234def',
  html_url: 'https://github.com/acme/api/actions/runs/77',
  created_at: '2026-10-26T10:00:00Z',
  run_started_at: '2026-10-26T10:05:00Z',
  updated_at: '2026-10-26T10:08:30Z',
  triggering_actor: { login: 'mia' },
  actor: { login: 'bob' },
  pull_requests: [{ number: 5 }],
};

const job = (name: string, status: GhJob['status'], conclusion?: GhJob['conclusion']): GhJob => ({ id: name.length, name, status, ...(conclusion ? { conclusion } : {}), url: `u/${name}`, steps: [] });

describe('reading runs from gh', () => {
  it('reads a run in Beluga’s words', () => {
    const { runs, total } = parseRuns(JSON.stringify({ total_count: 40, workflow_runs: [RUN, { nonsense: true }] }));
    expect(total).toBe(40);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: 77, workflow: 'CI', path: '.github/workflows/ci.yml', title: 'Fix the login', attempt: 2, status: 'completed', conclusion: 'failure', branch: 'fix/login', actor: 'mia', prs: [5] });
    expect(runs[0]!.startedAt - runs[0]!.createdAt).toBe(5 * 60_000);
  });

  it('drops the conclusion of a run that is still going', () => {
    const { runs } = parseRuns(JSON.stringify({ workflow_runs: [{ ...RUN, status: 'in_progress', conclusion: null }] }));
    expect(runs[0]!.conclusion).toBeUndefined();
    expect(runTone(runs[0]!)).toBe('running');
  });

  it('reads jobs and their steps', () => {
    const jobs = parseJobs(JSON.stringify({ jobs: [{ id: 1, name: 'test (ubuntu, 20)', status: 'completed', conclusion: 'success', html_url: 'x', started_at: '2026-10-26T10:00:00Z', completed_at: '2026-10-26T10:01:00Z', steps: [{ name: 'Set up job', number: 1, status: 'completed', conclusion: 'success' }] }] }));
    expect(jobs[0]).toMatchObject({ id: 1, name: 'test (ubuntu, 20)', conclusion: 'success', steps: [{ name: 'Set up job', number: 1 }] });
  });

  it('keeps the end of a log, without timestamps or colours', () => {
    const log = ['2026-10-26T10:00:00.1234567Z \u001b[31mfirst\u001b[0m', '2026-10-26T10:00:01.0000000Z second', '', ''].join('\n');
    expect(logTail(log)).toBe('first\nsecond');
    expect(logTail('a\nb\nc', 2)).toBe('b\nc');
    expect(logTail('##[group]Run npm test\nnpm test\n##[endgroup]\n##[error]Process completed with exit code 1.')).toBe('▸ Run npm test\nnpm test\nError: Process completed with exit code 1.');
  });
});

const CI = {
  name: 'CI',
  on: { push: { branches: ['main'] }, pull_request: null },
  jobs: {
    lint: { 'runs-on': 'ubuntu-latest', steps: [{ uses: 'actions/checkout@v4' }, { run: 'npm run lint' }] },
    test: { name: 'Tests', 'runs-on': '${{ matrix.os }}', strategy: { matrix: { os: ['ubuntu', 'macos'], node: [20, 22], exclude: [{ os: 'macos', node: 20 }] } }, steps: [{ name: 'Unit tests', run: 'npm test' }] },
    build: { needs: ['lint', 'test'], 'runs-on': 'ubuntu-latest', steps: [] },
    release: { needs: 'build', uses: './.github/workflows/release.yml', if: "github.ref == 'refs/heads/main'" },
  },
};

describe('a workflow as a graph', () => {
  it('reads triggers, jobs and needs', () => {
    const shape = readWorkflow(CI)!;
    expect(shape.triggers).toEqual([{ event: 'push', detail: 'main' }, { event: 'pull_request' }]);
    expect(shape.jobs.map((j) => [j.id, j.name, j.needs])).toEqual([
      ['lint', 'lint', []],
      ['test', 'Tests', []],
      ['build', 'build', ['lint', 'test']],
      ['release', 'release', ['build']],
    ]);
    expect(shape.jobs[0]!.steps).toEqual(['actions/checkout@v4', 'npm run lint']);
    expect(shape.jobs[1]!.matrix).toBe(3);
    expect(readWorkflow({ name: 'not a workflow' })).toBeUndefined();
    // A YAML 1.1 reader's `on`.
    expect(readWorkflow({ true: 'push', jobs: {} })!.triggers).toEqual([{ event: 'push' }]);
  });

  it('colours each job by how it went in a run, a matrix adding up', () => {
    const jobs = [job('lint', 'completed', 'success'), job('Tests (ubuntu, 20)', 'completed', 'success'), job('Tests (macos, 22)', 'completed', 'failure'), job('build', 'completed', 'skipped')];
    expect(jobsOf({ id: 'test', name: 'Tests' }, jobs)).toHaveLength(2);
    expect(toneOf(jobsOf({ id: 'test', name: 'Tests' }, jobs))).toBe('failed');
    const g = workflowGraph(readWorkflow(CI)!, { jobs });
    const by = (id: string) => g.nodes.find((n) => n.id === id)!;
    expect(by('job:lint').status).toBe('done');
    expect(by('job:test').status).toBe('failed');
    expect(by('job:test').emphasis).toBe(true);
    expect(by('job:build').status).toBe('idle');
    expect(by('job:release').sublabel).toContain('Not run');
  });
});

describe('GitHubCi', () => {
  const store = { getState: () => ({ projects: [{ id: 'p', root: '/nowhere', name: 'api' }] }) } as never;

  it('asks GitHub once for two screens, and again soon while something runs', async () => {
    let t = 1_000_000;
    const src = demoCiSource(() => t);
    let asked = 0;
    const counted = { ...src, runs: (...a: Parameters<typeof src.runs>) => (asked++, src.runs(...a)) };
    const ci = new GitHubCi({ store, repoOf: async () => repo, ghReady: async () => true, source: counted, localFiles: false, now: () => t });
    const [a, b] = await Promise.all([ci.list('p'), ci.list('p')]);
    expect(a).toBe(b);
    expect(asked).toBe(1);
    expect(a.kind === 'github' && a.runs.some((r) => r.status !== 'completed')).toBe(true);
    t += LIVE_TTL_MS + 1;
    await ci.list('p');
    expect(asked).toBe(2);
  });
});
