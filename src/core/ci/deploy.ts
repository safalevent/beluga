import type { GitHubRepo } from '../../workspaces/github.js';
import { type GhJob, type GhRun, type GhStep, type RunTone, isLive, runTone } from './model.js';

/**
 * What runs after a pull request merges, as the top bar shows it: every GitHub Actions run on the
 * merge commit (a push to main, a workflow started by another) and every deployment GitHub knows of
 * for it (Vercel, Netlify, Render… post theirs there), as stages in the order they ran, with one
 * phase for the whole: running, then deployed or failed. Matrix jobs fold into one stage
 * ("test (ubuntu, 20)" and "test (macos, 22)" are "test"), so the track stays short. Browser-safe.
 */

/** A deployment GitHub knows of for a commit, with its latest status. */
export interface GhDeployment {
  readonly id: number;
  /** "production", "Preview"… */
  readonly environment: string;
  /** Who made it: "vercel[bot]", "github-actions[bot]". */
  readonly creator?: string;
  /** Its latest status: queued, in_progress, pending, success, failure, error, inactive. */
  readonly state: string;
  /** Where it runs now, once deployed. */
  readonly envUrl?: string;
  /** Its logs, on the service that deployed it. */
  readonly logUrl?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** One stage of the pipeline: a job (or a matrix of them), or a deployment by an outside service. */
export interface DeployStage {
  readonly id: string;
  readonly name: string;
  readonly kind: 'job' | 'deployment';
  readonly tone: RunTone;
  /** The workflow it belongs to ("CI", "Deploy"), for jobs. */
  readonly workflow?: string;
  readonly runId?: number;
  readonly startedAt?: number;
  readonly completedAt?: number;
  /** Where to see it: the job on GitHub, or the deployment's logs. */
  readonly url?: string;
  /** The jobs behind it (more than one for a matrix). */
  readonly jobs: readonly GhJob[];
  /** For a deployment: its environment, and where it runs now. */
  readonly environment?: string;
  readonly envUrl?: string;
  /**
   * It failed, but its failure doesn't fail the whole: 'allowed' when its run passed anyway
   * (continue-on-error), 'yours' when you said not to count it (by checkKey, per project).
   */
  readonly uncounted?: 'allowed' | 'yours';
}

export type DeployPhase = 'running' | 'waiting' | 'deployed' | 'failed' | 'cancelled';

export interface Deploy {
  readonly sha: string;
  readonly phase: DeployPhase;
  /** Something in it deploys (a job or workflow named so, or a deployment): else it's main's checks. */
  readonly deploys: boolean;
  readonly stages: readonly DeployStage[];
  /** The stage to look at: the failed one, else the one running, else the last. */
  readonly current: number;
  readonly runs: readonly GhRun[];
  readonly startedAt: number;
  /** When the last stage ended (finished phases only). */
  readonly finishedAt?: number;
  /** Where the deployed thing runs (a deployment's URL), once there is one. */
  readonly liveUrl?: string;
  /** Jobs (and outside deployments) finished, of all of them: "7/18" at a glance. */
  readonly done: number;
  readonly total: number;
  /** The one job worth naming in one line: what failed, else what runs furthest along (a deploy first), else the last. */
  readonly headline?: string;
  /**
   * When it usually ends, from its workflows' last runs that passed (withEstimate): each run's start
   * plus its workflow's usual time, the latest of them. With how long it usually takes from its
   * first start, and how many past runs the fewest-known workflow had to go on.
   */
  readonly expectedAt?: number;
  readonly typicalMs?: number;
  readonly basedOn?: number;
}

/** How many past runs of a workflow its usual time comes from. */
export const TYPICAL_RUNS = 10;

/** A workflow's usual time and how many runs it comes from. */
export interface Typical {
  readonly ms: number;
  readonly count: number;
}

/**
 * A workflow's usual time, from its newest runs (newest first, as GitHub lists them): the median of
 * at most `n` that passed (one slow run doesn't move it). Fewer than two: no guide, undefined.
 */
export function typicalDuration(runs: readonly GhRun[], n = TYPICAL_RUNS): Typical | undefined {
  const took = runs
    .filter((r) => r.status === 'completed' && r.conclusion === 'success' && r.updatedAt > r.startedAt)
    .slice(0, n)
    .map((r) => r.updatedAt - r.startedAt)
    .sort((a, b) => a - b);
  if (took.length < 2) return undefined;
  const mid = took.length >> 1;
  const ms = took.length % 2 ? took[mid]! : Math.round((took[mid - 1]! + took[mid]!) / 2);
  return { ms, count: took.length };
}

/** The deploy with when it should end, from each run's workflow's usual time (by run id); unchanged with none known. */
export function withEstimate(deploy: Deploy, typical: ReadonlyMap<number, Typical>): Deploy {
  const known = deploy.runs.flatMap((r) => {
    const t = typical.get(r.id);
    return t ? [{ end: r.startedAt + t.ms, count: t.count }] : [];
  });
  if (!known.length) return deploy;
  const expectedAt = Math.max(...known.map((k) => k.end));
  return { ...deploy, expectedAt, typicalMs: expectedAt - deploy.startedAt, basedOn: Math.min(...known.map((k) => k.count)) };
}

/** What's left, in a glance: "~3m", "<1m"; "over" once past when it usually ends; undefined when not known or not going. */
export function timeLeft(deploy: Pick<Deploy, 'phase' | 'expectedAt'>, now: number): { readonly words: string; readonly over: boolean } | undefined {
  if (deploy.expectedAt === undefined || (deploy.phase !== 'running' && deploy.phase !== 'waiting')) return undefined;
  const left = deploy.expectedAt - now;
  if (left <= 0) return { words: 'longer than usual', over: true };
  if (left < 60_000) return { words: '<1m', over: false };
  const mins = Math.round(left / 60_000);
  return { words: mins < 60 ? `~${mins}m` : `~${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`, over: false };
}

/** What asking for a merge commit's deploy gives (the same shapes as RunsList). */
export type DeployList =
  | { readonly kind: 'none' }
  | { readonly kind: 'no_gh'; readonly repo: GitHubRepo }
  | { readonly kind: 'error'; readonly repo: GitHubRepo; readonly message: string }
  /** `deploy` undefined: nothing ran on that commit (yet). */
  | { readonly kind: 'github'; readonly repo: GitHubRepo; readonly deploy?: Deploy; readonly fetchedAt: number };

const DEPLOY_WORDS = /\b(deploy\w*|release|publish\w*|ship|rollout|roll out|cd|production|prod|promote)\b/i;

const noMatrix = (name: string): string => name.replace(/\s*\([^()]*\)\s*$/, '').trim() || name;

/**
 * Which stage a job belongs to: a reusable workflow's caller ("test / cloud" and "test / … / mark"
 * are "test"), else the job without its matrix values ("test (ubuntu-latest, 20)" → "test").
 */
export const stageName = (job: string): string => noMatrix(job.split(' / ')[0]!.trim() || job);

/** A job's own words, for one line: "build / Build image" → "Build image", without matrix values. */
export const jobWords = (job: string): string => noMatrix(job.split(' / ').pop()!.trim() || job);

const ACTIONS_BOT = /^github-actions/i;

/** How a group of jobs is going, as one: a failure wins, then running, waiting, queued; all passed or skipped is passed. */
function toneOf(tones: readonly RunTone[]): RunTone {
  if (!tones.length) return 'queued';
  for (const t of ['failed', 'running', 'waiting', 'queued', 'cancelled'] as const) if (tones.includes(t)) return t;
  return tones.every((t) => t === 'skipped') ? 'skipped' : 'passed';
}

const DEPLOYMENT_TONE: Readonly<Record<string, RunTone>> = { success: 'passed', inactive: 'passed', failure: 'failed', error: 'failed', in_progress: 'running', queued: 'queued', pending: 'queued', waiting: 'waiting' };
export const deploymentTone = (state: string): RunTone => DEPLOYMENT_TONE[state] ?? 'queued';

const minOf = (xs: readonly (number | undefined)[]): number | undefined => {
  const ns = xs.filter((x): x is number => typeof x === 'number' && x > 0);
  return ns.length ? Math.min(...ns) : undefined;
};
const maxOf = (xs: readonly (number | undefined)[]): number | undefined => {
  const ns = xs.filter((x): x is number => typeof x === 'number' && x > 0);
  return ns.length ? Math.max(...ns) : undefined;
};

/** A run's jobs as stages, matrix jobs folded into one. */
function jobStages(run: GhRun, jobs: readonly GhJob[]): DeployStage[] {
  const groups = new Map<string, GhJob[]>();
  for (const job of jobs) {
    const name = stageName(job.name);
    groups.set(name, [...(groups.get(name) ?? []), job]);
  }
  return [...groups].map(([name, js]): DeployStage => {
    const tone = toneOf(js.map(runTone));
    const done = js.every((j) => !isLive(j));
    const startedAt = minOf(js.map((j) => j.startedAt));
    const completedAt = done ? maxOf(js.map((j) => j.completedAt)) : undefined;
    const failed = js.find((j) => runTone(j) === 'failed');
    const url = (failed ?? js[0])?.url;
    return { id: `job:${run.id}:${name}`, name, kind: 'job', tone, workflow: run.workflow, runId: run.id, ...(startedAt ? { startedAt } : {}), ...(completedAt ? { completedAt } : {}), ...(url ? { url } : {}), jobs: js };
  });
}

function deploymentStage(d: GhDeployment): DeployStage {
  const tone = deploymentTone(d.state);
  const done = tone === 'passed' || tone === 'failed';
  return { id: `dep:${d.id}`, name: d.environment, kind: 'deployment', tone, environment: d.environment, startedAt: d.createdAt, ...(done ? { completedAt: d.updatedAt } : {}), ...(d.logUrl ? { url: d.logUrl } : {}), ...(d.envUrl ? { envUrl: d.envUrl } : {}), jobs: [] };
}

/** Stages in the order they ran; ones not started yet after, in GitHub's order. */
function ordered(stages: readonly DeployStage[]): DeployStage[] {
  return stages
    .map((s, i) => ({ s, i }))
    .sort((a, b) => (a.s.startedAt ?? Number.MAX_SAFE_INTEGER) - (b.s.startedAt ?? Number.MAX_SAFE_INTEGER) || a.i - b.i)
    .map(({ s }) => s);
}

function phaseOf(stages: readonly DeployStage[]): DeployPhase {
  const tones = stages.map((s) => s.tone);
  if (tones.includes('failed')) return 'failed';
  if (tones.includes('running') || tones.includes('queued')) return 'running';
  if (tones.includes('waiting')) return 'waiting';
  if (tones.includes('cancelled')) return 'cancelled';
  return 'deployed';
}

/**
 * The pipeline after a merge, from the runs on its commit (each with its jobs) and its deployments.
 * Pull-request runs don't count (they ran before the merge). Undefined when nothing ran there.
 */
export function deployOf(sha: string, runs: ReadonlyArray<{ readonly run: GhRun; readonly jobs: readonly GhJob[] }>, deployments: readonly GhDeployment[] = []): Deploy | undefined {
  const after = runs.filter(({ run }) => run.event !== 'pull_request' && run.event !== 'pull_request_target');
  // A deployment Actions made is one of its own jobs already: only outside services add a stage.
  const outside = deployments.filter((d) => !ACTIONS_BOT.test(d.creator ?? ''));
  const stages = ordered([
    ...after.flatMap(({ run, jobs }) => {
      const js = jobStages(run, jobs);
      // Queued, with no jobs yet: the run itself stands for them.
      return js.length ? js : [{ id: `run:${run.id}`, name: run.workflow, kind: 'job', tone: runTone(run), workflow: run.workflow, runId: run.id, url: run.url, jobs: [] } satisfies DeployStage];
    }),
    ...outside.map(deploymentStage),
  ]);
  if (!stages.length) return undefined;
  const marked = stages.map((st) => (st.tone === 'failed' && allowedToFail(st, after) ? { ...st, uncounted: 'allowed' as const } : st));
  const deploys = deployments.length > 0 || after.some(({ run, jobs }) => DEPLOY_WORDS.test(run.workflow) || DEPLOY_WORDS.test(run.path ?? '') || jobs.some((j) => DEPLOY_WORDS.test(j.name)));
  const startedAt = minOf([...after.map(({ run }) => run.startedAt), ...stages.map((s) => s.startedAt)]) ?? 0;
  const live = [...deployments].sort((a, b) => b.updatedAt - a.updatedAt).find((d) => d.envUrl && deploymentTone(d.state) === 'passed');
  const units = unitsOf(marked);
  const done = units.filter((u) => u.tone !== 'running' && u.tone !== 'queued' && u.tone !== 'waiting').length;
  return {
    sha,
    deploys,
    runs: after.map(({ run }) => run),
    startedAt,
    ...(live?.envUrl ? { liveUrl: live.envUrl } : {}),
    done,
    total: units.length,
    ...summary(marked),
  };
}

/** A failed job stage whose run still passed: its jobs may fail (continue-on-error). */
function allowedToFail(stage: DeployStage, runs: ReadonlyArray<{ readonly run: GhRun }>): boolean {
  const run = stage.kind === 'job' && stage.runId ? runs.find((r) => r.run.id === stage.runId)?.run : undefined;
  return run?.status === 'completed' && run.conclusion === 'success';
}

/** A stage's jobs (or the stage itself, with none) as units to count and name. */
function unitsOf(stages: readonly DeployStage[]): Array<{ readonly name: string; readonly tone: RunTone; readonly startedAt?: number | undefined }> {
  return stages.flatMap((st) => (st.jobs.length ? st.jobs.map((j) => ({ name: j.name, tone: runTone(j), startedAt: j.startedAt })) : [{ name: st.name, tone: st.tone, startedAt: st.startedAt }]));
}

/** The phase, the stage to look at, when it ended and the one line, from the stages that count. */
function summary(stages: readonly DeployStage[]): Pick<Deploy, 'stages' | 'phase' | 'current' | 'finishedAt' | 'headline'> {
  const counts = (st: DeployStage): boolean => !st.uncounted;
  const phase = phaseOf(stages.filter(counts));
  const at = (pick: (st: DeployStage) => boolean): number => stages.findIndex((st) => counts(st) && pick(st));
  const failedAt = at((st) => st.tone === 'failed');
  const runningAt = at((st) => st.tone === 'running' || st.tone === 'waiting');
  const queuedAt = at((st) => st.tone === 'queued');
  const current = failedAt >= 0 ? failedAt : runningAt >= 0 ? runningAt : queuedAt >= 0 ? queuedAt : stages.length - 1;
  const finishedAt = phase === 'running' || phase === 'waiting' ? undefined : maxOf(stages.map((s) => s.completedAt));
  const headline = headlineOf(unitsOf(stages.filter(counts)));
  return { stages, phase, current, ...(finishedAt ? { finishedAt } : {}), ...(headline ? { headline } : {}) };
}

/** What names a check in your list of ones not to count: "Markdown links › links", or the stage alone. */
export const checkKey = (stage: Pick<DeployStage, 'name' | 'workflow'>): string => (stage.workflow ? `${stage.workflow} › ${stage.name}` : stage.name);

/**
 * The deploy with the checks you said not to count (by checkKey) set apart: their failure no longer
 * fails it, so it reads Deployed (or still Deploying) with them shown as not counted.
 */
export function withUncounted(deploy: Deploy, yours: readonly string[] | undefined): Deploy {
  const names = new Set(yours ?? []);
  const had = deploy.stages.some((st) => st.uncounted === 'yours');
  if (!names.size && !had) return deploy;
  const stages = deploy.stages.map((st): DeployStage => {
    const { uncounted, ...rest } = st;
    const mine = st.tone === 'failed' && names.has(checkKey(st));
    if (uncounted === 'allowed') return st;
    return mine ? { ...rest, uncounted: 'yours' } : rest;
  });
  const { finishedAt: _f, headline: _h, ...rest } = deploy;
  return { ...rest, ...summary(stages) };
}

/** The job to name in one line (see Deploy.headline). */
function headlineOf(units: ReadonlyArray<{ readonly name: string; readonly tone: RunTone; readonly startedAt?: number | undefined }>): string | undefined {
  const failed = units.find((u) => u.tone === 'failed');
  if (failed) return jobWords(failed.name);
  const going = units.filter((u) => u.tone === 'running' || u.tone === 'waiting').sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  const pick = going.find((u) => DEPLOY_WORDS.test(u.name)) ?? going[0];
  if (pick) return jobWords(pick.name);
  const queued = units.find((u) => u.tone === 'queued');
  if (queued) return jobWords(queued.name);
  return units.length ? jobWords(units[units.length - 1]!.name) : undefined;
}

/** The pill's words: "Deploying", "Deployed", "Deploy failed" (or main's checks, when nothing deploys). */
export function deployWords(d: Pick<Deploy, 'phase' | 'deploys'>): string {
  const words: Record<DeployPhase, readonly [string, string]> = {
    running: ['Deploying', 'Checking main'],
    waiting: ['Deploy waiting', 'Main waiting'],
    deployed: ['Deployed', 'Main passed'],
    failed: ['Deploy failed', 'Main failed'],
    cancelled: ['Deploy cancelled', 'Main cancelled'],
  };
  return words[d.phase][d.deploys ? 0 : 1];
}

/** Still worth watching. */
export const deployLive = (d: Pick<Deploy, 'phase'>): boolean => d.phase === 'running' || d.phase === 'waiting';

/** The steps of a stage's jobs that failed: "Unit tests" in "test (macos-latest, 20)". */
function failedSteps(stage: DeployStage): string[] {
  return stage.jobs.flatMap((j) => (runTone(j) === 'failed' ? [`${j.name}${failedStep(j.steps) ? ` at step “${failedStep(j.steps)}”` : ''} (job ${j.id}, ${j.url})`] : []));
}
const failedStep = (steps: readonly GhStep[]): string | undefined => steps.find((s) => runTone(s) === 'failed')?.name;

/**
 * What the worktree's agent is asked when a deploy after its merge failed: what failed and where,
 * how to read why, and to fix it on a new branch with a pull request (main is never pushed to).
 */
export function investigateDeployPrompt(p: { readonly pr: { readonly number: number; readonly url: string }; readonly into: string; readonly deploy: Deploy; readonly repo?: GitHubRepo }): string {
  const { deploy, pr, into } = p;
  const failed = deploy.stages.filter((s) => s.tone === 'failed' && !s.uncounted);
  const what = deploy.deploys ? 'the deploy' : `the checks on ${into}`;
  const lines = failed.flatMap((s) => (s.kind === 'deployment' ? [`- Deployment to ${s.environment ?? s.name} failed${s.url ? ` (logs: ${s.url})` : ''}`] : [`- ${s.workflow ? `${s.workflow} › ` : ''}${s.name}: ${failedSteps(s).join('; ') || 'failed'}`]));
  const runs = deploy.runs.filter((r) => runTone(r) === 'failed').map((r) => `- ${r.workflow} run ${r.id}: ${r.url}`);
  const repoArg = p.repo ? ` -R ${p.repo.owner}/${p.repo.repo}` : '';
  return [
    `Pull request #${pr.number} (${pr.url}) was merged into ${into}, and ${what} that ran on its merge commit ${deploy.sha.slice(0, 12)} failed. Find out why and fix it.`,
    '',
    'What failed:',
    ...(lines.length ? lines : ['- (no single job reported a failure; look at the runs below)']),
    ...(runs.length ? ['', 'Runs:', ...runs] : []),
    '',
    'How to go about it:',
    `1. Read the failure first: \`gh run view <run id> --log-failed${repoArg}\` for each failed run (or \`gh api repos/{owner}/{repo}/actions/jobs/<job id>/logs\`), and for an outside deployment its logs link above. Quote the lines that matter.`,
    `2. Decide whether this pull request's change caused it, or something outside the code did (a secret or environment variable, the hosting service, a flaky step, an expired token). Compare with the last run on ${into} that passed: \`gh run list --branch ${into} --limit 10${repoArg}\`.`,
    `3. If it is the code: commit anything uncommitted, then \`git fetch origin\` and \`git merge origin/${into}\` so this branch has what ${into} has. Fix it here, and run the same commands the failed step runs (the build, the tests) until they pass. Commit, push, and open a new pull request for the fix with \`gh pr create\`. Never push to ${into} directly, never force-push.`,
    '4. If it is not the code (a setting, a secret, the service): change nothing, and say exactly what someone has to do and where.',
    '5. If it looks flaky, say so with the evidence; do not re-run anything without saying so first.',
    '',
    'End with a short summary: what failed, why, and what you did or what is needed.',
  ].join('\n');
}
