import type { MetricSeries, RunSummary, Sentinel, SentinelAccess, SentinelPatch, StepDraft, StepRun } from '../core/sentinel/model.js';
import { type SyncEntryOf, type SyncedMetric, type SyncedRun, runForTeam, runStamp, sentinelForTeam } from '../core/sentinel/sync-model.js';
import { nextRunAt } from '../core/sentinel/clock.js';
import { redactSecrets } from '../shared/steps.js';

/**
 * The demo factory's sentinels, answered as a factory answers (sentinel.syncList and the calls your
 * page sends there): yours, which ran on a fallback one night, one Mia shares, and one she unlocked.
 */

const HOUR = 3_600_000;
const LOCAL = { kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b' } as const;
const NIGHTLY = 'factory-sentinel-nightly';
const PREVIEWS = 'factory-sentinel-previews';
const RELEASES = 'factory-sentinel-releases';

interface Held {
  sentinel: Sentinel;
  readonly owner: string;
  readonly mine: boolean;
  runs: readonly RunSummary[];
}

export class DemoSentinels {
  private readonly held: Held[];
  private n = 0;
  private readonly follows = new Set<string>();

  constructor(
    private readonly now: () => number,
    /** Whether it's shared with the team, as the demo's factory view says. */
    private readonly access: (id: string) => SentinelAccess,
    private readonly changed: () => void,
  ) {
    const at = now();
    const base = { access: 'look', limits: { minutes: 30, pauseAfter: 3 }, notify: 'both', paused: false, failures: 0, createdAt: at - 9 * 24 * HOUR, updatedAt: at - 9 * 24 * HOUR } as const;
    const nightly: Sentinel = {
      ...base,
      id: NIGHTLY,
      name: 'Nightly build and tests',
      icon: 'flask',
      trigger: { kind: 'schedule', every: 'day', at: '02:00', missed: 'catch-up' },
      steps: [
        { kind: 'script', id: 'st_test', name: 'Run the tests', command: 'npm test', cwd: 'project', timeoutSec: 900 },
        { kind: 'claude', id: 'st_read', name: 'Read what failed', where: 'project', prompt: 'Read {{previous}}. Say what failed and why, in five lines at most.', runtime: 'local', model: LOCAL.model, runsWith: LOCAL, fallbacks: [{ runtime: 'claude', runsWith: { kind: 'mine', agent: 'claude' } }, { runtime: 'claude', runsWith: { kind: 'factory', id: 'runner-claude' } }] },
        { kind: 'claude', id: 'st_write', name: 'Write the brief', where: 'project', prompt: 'Write a short brief for the team from {{previous}}.', runtime: 'claude', runsWith: { kind: 'mine', agent: 'claude' } },
        { kind: 'measure', id: 'st_keep', name: 'Keep the count', from: 'previous', metrics: [{ name: 'tests', label: 'Tests that pass', unit: 'count', better: 'up' }] },
      ],
    };
    const previews: Sentinel = { ...base, id: PREVIEWS, name: 'Preview deploys', icon: 'pulse', trigger: { kind: 'schedule', every: 'hours', hours: 6, at: '00:00', missed: 'skip' }, steps: [{ kind: 'claude', id: 'st_look', name: 'Look at each preview', where: 'project', prompt: 'Mia’s own words' }] };
    const releases: Sentinel = {
      ...base,
      id: RELEASES,
      name: 'Release notes',
      icon: 'tag',
      team: true,
      changedBy: { id: 'theo', name: 'Theo' },
      updatedAt: at - 3 * HOUR,
      trigger: { kind: 'schedule', every: 'week', days: [5], at: '15:00', missed: 'catch-up' },
      steps: [
        { kind: 'claude', id: 'st_merged', name: 'Read what was merged', where: 'project', prompt: 'List this week’s merged pull requests, grouped by what a customer notices.', runtime: 'local', model: LOCAL.model, runsWith: LOCAL, fallbacks: [{ runtime: 'claude', runsWith: { kind: 'factory', id: 'runner-claude' } }] },
        { kind: 'claude', id: 'st_notes', name: 'Write the notes', where: 'project', prompt: 'Write release notes from {{previous}}, in plain words.', runtime: 'claude', runsWith: { kind: 'factory', id: 'runner-claude' } },
      ],
    };
    this.held = [
      { sentinel: nightly, owner: 'Ada', mine: true, runs: [5, 4, 3, 2, 1].map((d) => this.nightlyRun(at - d * 24 * HOUR + 6 * HOUR, d)) },
      { sentinel: previews, owner: 'Mia', mine: false, runs: [2, 1].map((d) => this.run(previews, at - d * 6 * HOUR, d === 1 ? '4 previews are up, 1 is slow: new-hero takes 6 s' : '5 previews are up', [{ ranWith: 'Your Claude' }])) },
      { sentinel: releases, owner: 'Mia', mine: false, runs: [{ ...this.run(releases, at - 5 * 24 * HOUR, 'Notes for 9 changes: cards at checkout, and a faster home page', [{ ranWith: `${LOCAL.model} on build-box` }, { ranWith: 'build-box’s Claude Max' }]), team: true }] },
    ];
  }

  private run(s: Sentinel, startedAt: number, headline: string, steps: ReadonlyArray<Partial<StepRun>>): RunSummary {
    return { id: `run_demo_${++this.n}`, sentinelId: s.id, by: 'schedule', trigger: { kind: 'schedule', summary: 'Every day at 2:00' }, state: 'done', startedAt, endedAt: startedAt + 4 * 60_000, headline, tasks: [], steps: s.steps.map((st, i) => ({ id: st.id, state: 'done', startedAt: startedAt + i * 60_000, endedAt: startedAt + (i + 1) * 60_000, ...steps[i] })) };
  }

  private nightlyRun(startedAt: number, day: number): RunSummary {
    const down = day === 1;
    const read: Partial<StepRun> = down ? { ranWith: 'Your Claude', tried: [{ label: `${LOCAL.model} on build-box`, why: 'Its server on build-box doesn’t answer' }] } : { ranWith: `${LOCAL.model} on build-box` };
    const s = { id: NIGHTLY, steps: [{ id: 'st_test' }, { id: 'st_read' }, { id: 'st_write' }, { id: 'st_keep' }] } as unknown as Sentinel;
    return this.run(s, startedAt, down ? '318 tests pass; checkout.spec.ts was slow again' : `${318 - day * 2} tests pass, nothing to do`, [{}, read, { ranWith: 'Your Claude' }, {}]);
  }

  /** Those your app keeps a copy of. */
  private heard = (): Held[] => this.held.filter((h) => h.mine || (this.follows.has(h.sentinel.id) && this.access(h.sentinel.id) !== 'private'));
  /** All of it, or what a teammate gets of a locked one. */
  private whole = (h: Held): boolean => h.mine || this.access(h.sentinel.id) === 'open';

  rev = (): string => this.heard().map((h) => `${h.sentinel.id}:${h.sentinel.updatedAt}:${h.sentinel.paused}:${this.access(h.sentinel.id)}:${h.runs.length}`).join().slice(-80);

  follow(id: string, on: boolean): void {
    if (on) this.follows.add(id);
    else this.follows.delete(id);
  }

  call(method: string, args: readonly unknown[]): unknown {
    const [ref] = args;
    const held = this.held.find((h) => h.sentinel.id === ref || h.runs.some((r) => r.id === ref));
    switch (method) {
      case 'sentinel.syncList':
        return { v: 1, items: this.heard().map((h) => this.entry(h)) };
      case 'sentinel.syncRuns':
        return this.heard().flatMap((h) => h.runs.filter((r) => (ref as string[]).includes(r.id)).map((r): SyncedRun => ({ run: this.whole(h) ? r : runForTeam(r, h.owner), report: this.report(r) })));
      case 'sentinel.syncMetric':
        return this.metric();
      case 'sentinel.runGet':
        return { run: held!.runs.find((r) => r.id === ref), sentinel: { id: held!.sentinel.id, name: held!.sentinel.name }, report: this.report(held!.runs.find((r) => r.id === ref)!) };
      case 'sentinel.create': {
        const { steps, projectId: _p, ...draft } = args[0] as { name: string; steps?: readonly StepDraft[]; projectId?: string };
        const at = this.now();
        const made = { icon: 'eye', trigger: { kind: 'manual' }, access: 'look', limits: { minutes: 30, pauseAfter: 3 }, notify: 'mac', ...draft, id: `sn_demo_${++this.n}`, steps: this.named(steps ?? []), paused: true, failures: 0, createdAt: at, updatedAt: at } as Sentinel;
        this.held.push({ sentinel: made, owner: 'Ada', mine: true, runs: [] });
        return this.done(made);
      }
      case 'sentinel.update': {
        const { projectId: _p, steps, limits, base: _b, accounts, ...patch } = args[1] as SentinelPatch;
        const { team, ...was } = held!.sentinel;
        held!.sentinel = { ...was, ...(team && !accounts ? { team } : {}), changedBy: { id: 'ada', name: 'Ada' }, ...patch, ...(steps ? { steps: this.named(steps) } : {}), limits: { ...held!.sentinel.limits, ...limits }, updatedAt: this.now() } as Sentinel;
        return this.done(held!.sentinel);
      }
      case 'sentinel.pause':
        held!.sentinel = { ...held!.sentinel, paused: args[1] === true, updatedAt: this.now() };
        return this.done(held!.sentinel);
      case 'sentinel.run': {
        const run = this.run(held!.sentinel, this.now() - 1000, '318 tests pass, nothing to do', held!.sentinel.steps.map((st) => (st.kind === 'claude' ? { ranWith: 'Your Claude' } : {})));
        held!.runs = [...held!.runs, run];
        return this.done(run);
      }
      case 'sentinel.remove':
        this.held.splice(this.held.indexOf(held!), 1);
        return this.done(undefined);
      default:
        return undefined;
    }
  }

  private named = (steps: readonly StepDraft[]): Sentinel['steps'] => steps.map((st, i) => ({ ...st, id: st.id ?? `st_${++this.n}`, name: st.name || `Step ${i + 1}` })) as Sentinel['steps'];

  private done<T>(value: T): T {
    this.changed();
    return value;
  }

  private entry(h: Held): SyncEntryOf {
    const { owner, mine, runs } = h;
    // Unlocked, it leaves its owner's accounts; it stays so once it's locked again.
    if (this.access(h.sentinel.id) === 'open' && !h.sentinel.team) h.sentinel = { ...h.sentinel, team: true };
    const { sentinel } = h;
    const whole = this.whole(h);
    const last = runs.at(-1)?.endedAt;
    const next = sentinel.paused || sentinel.trigger.kind !== 'schedule' ? undefined : nextRunAt(sentinel.trigger, last, this.now());
    return { ...(next !== undefined ? { nextAt: next } : {}), sentinel: whole ? sentinel : sentinelForTeam(sentinel), mine, owner, access: this.access(sentinel.id), project: { name: 'bob-api' }, runs: runs.map((r) => [r.id, runStamp(r, whole)] as const), metrics: sentinel.id === NIGHTLY && last ? [['tests', last]] : [] };
  }

  private metric(): SyncedMetric {
    const { runs } = this.held.find((h) => h.sentinel.id === NIGHTLY)!;
    const lines = runs.map((r, i) => ({ at: r.endedAt!, runId: r.id, value: 308 + i * 2 }));
    return { metric: { sentinelId: NIGHTLY, name: 'tests', label: 'Tests that pass', unit: 'count', better: 'up', kind: 'number', points: lines } satisfies MetricSeries, lines };
  }

  private report = (r: RunSummary): string => redactSecrets(`${r.headline}\n\n- The build took 3 min 40 s\n- Nothing needs you this morning`);
}
