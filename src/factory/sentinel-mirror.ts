import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { GuestState, SentinelGuests, SentinelMethod } from '../core/sentinel/guests.js';
import type { NoticeEvent } from '../core/notify.js';
import { MetricFiles } from '../core/sentinel/metric-files.js';
import type { MetricLine } from '../core/sentinel/metrics.js';
import { OUTPUT_STEP_KINDS, outputFormat } from '../core/sentinel/dashboard-model.js';
import { KEEP_IN_STATE, type MetricSeries, type RunDetail, type RunSummary, STEP_OUTPUT_IN_STATE, type Sentinel, type SentinelAccess, type SentinelAction, type SentinelDraft, type StepOutput, isLive, isToldOf } from '../core/sentinel/model.js';
import { SYNC_RUNS_MAX, SyncEntry, type SyncEntryOf, SyncList, SyncRuns, syncEntries, type SyncedMetric, type SyncedRun } from '../core/sentinel/sync-model.js';
import { SavedRunSchema } from '../core/sentinel/schema.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { Args } from '../ipc/api.js';
import type { FactoryView } from '../shared/factory.js';
import { sameRepo } from '../shared/repo-key.js';

/**
 * Your sentinels on the factories you're in, and the shared ones you follow, on this computer
 * (docs/factory.md, Sentinels). Each factory's view says when something moved (`sentinels.rev`);
 * this then asks for its list and takes the runs and numbers it lacks. A run is known by its id and
 * a number by its run and time, so a week offline or an answer lost halfway ends in the same copy.
 *
 * The copy is kept in ~/.beluga/factory-sentinels, never in sentinel.json: an older Beluga here
 * would run what it finds there.
 */

const ID = /^[\w-]{1,80}$/;
/** A list that couldn't be read is asked for again after this. */
const AGAIN_MS = 60_000;
/** Runs that ended more than this ago were missed, not watched: they're told in one line. */
const LATE_MS = 10 * 60_000;
/** More than this many at once are told in one line too. */
const EACH = 3;
/** This many changes at once go to the screens as the whole slice. */
const BULK = 20;

const KeptFile = z.object({ v: z.literal(1), items: z.array(z.object({ entry: SyncEntry, runs: z.array(SavedRunSchema), metrics: z.record(z.string(), z.unknown()) })) });
const KeptRun = z.object({ report: z.string().optional(), outputs: z.array(z.string().nullable()).optional() });
type KeptRun = z.infer<typeof KeptRun>;

interface Copy {
  readonly entry: SyncEntryOf;
  readonly runs: readonly RunSummary[];
  readonly metrics: Readonly<Record<string, MetricSeries>>;
}

export interface SentinelMirrorDeps {
  /** ~/.beluga/factory-sentinels; null: in memory (tests, the demo). */
  readonly dir: string | null;
  readonly factories: () => readonly FactoryView[];
  readonly call: (factory: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  readonly projects: () => ReadonlyArray<{ readonly id: string; readonly name: string; readonly origin?: string | undefined }>;
  /** A sentinel of this computer's own with that id (one on its way there or back): it's shown, not the copy. */
  readonly own: (id: string) => boolean;
  readonly dispatch: (action: SentinelAction) => void;
  /** Send the screens everything again (many changes at once). */
  readonly showAll: () => void;
  /** The steps the boards show changed what they said. */
  readonly outputsChanged: (sentinelId: string) => void;
  readonly notify: (e: NoticeEvent) => void;
  /** A run ended there: the sentinel says so in its own chat here, with its report. */
  readonly ran?: (s: Sentinel, run: RunSummary, report: string | undefined) => void;
  readonly now?: () => number;
}

export class SentinelMirror implements SentinelGuests {
  private readonly copies = new Map<string, Map<string, Copy>>();
  private readonly files = new Map<string, MetricFiles>();
  private readonly memory = new Map<string, KeptRun>();
  private readonly revs = new Map<string, string>();
  private readonly pulling = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private cached?: GuestState | undefined;
  private readonly stops: Array<() => void> = [];
  private closed = false;

  constructor(private readonly deps: SentinelMirrorDeps) {}

  // ---- when

  /** The factories' views as they are now: a new one is read from disk, one that moved is asked, one you left goes. */
  look(): void {
    if (this.closed) return;
    const views = this.deps.factories();
    for (const f of views) {
      if (!this.copies.has(f.id)) this.load(f.id);
      const rev = f.online ? f.sentinels?.rev : undefined;
      if (rev !== undefined && rev !== this.revs.get(f.id)) void this.sync(f.id).catch(() => this.later(f.id));
    }
    // No views yet at start says nothing about having left.
    if (views.length) for (const id of [...this.copies.keys()]) if (!views.some((f) => f.id === id)) this.forget(id);
  }

  /** Take what's new on a factory now; one already going is waited for, then asked again. */
  async sync(factory: string): Promise<void> {
    const before = this.pulling.get(factory);
    if (before) await before.catch(() => undefined);
    const going = this.pulling.get(factory);
    if (going) return going;
    const rev = this.view(factory)?.sentinels?.rev;
    const work = this.pull(factory).then(() => void (rev !== undefined && this.revs.set(factory, rev)));
    this.pulling.set(factory, work);
    try {
      await work;
    } finally {
      this.pulling.delete(factory);
    }
    // Moved again meanwhile.
    if (this.view(factory)?.sentinels?.rev !== rev) this.look();
  }

  /** Undone when it stops. */
  also(stop: () => void): void {
    this.stops.push(stop);
  }

  stop(): void {
    this.closed = true;
    for (const off of this.stops) off();
    for (const t of this.timers.values()) clearTimeout(t);
  }

  private later(factory: string): void {
    if (this.closed || this.timers.has(factory)) return;
    const t = setTimeout(() => {
      this.timers.delete(factory);
      this.look();
    }, AGAIN_MS);
    t.unref?.();
    this.timers.set(factory, t);
  }

  private view = (factory: string): FactoryView | undefined => this.deps.factories().find((f) => f.id === factory);

  // ---- taking

  private async pull(factory: string): Promise<void> {
    const list = SyncList.parse(await this.deps.call(factory, 'sentinel.syncList', []));
    const had = this.copies.get(factory) ?? new Map<string, Copy>();
    const next = new Map<string, Copy>();
    const actions: SentinelAction[] = [];
    const ended: Array<{ readonly s: Sentinel; readonly run: RunSummary; readonly mine: boolean }> = [];
    const { entries, unread } = syncEntries(list.items);
    // One this Beluga can't read yet stays as it was last read.
    for (const id of unread) if (had.has(id)) next.set(id, had.get(id)!);
    for (const entry of entries) {
      const sid = entry.sentinel.id;
      if (!ID.test(sid)) continue;
      const was = had.get(sid);
      const { runs, fresh } = await this.takeRuns(factory, entry, was);
      const metrics = await this.takeMetrics(factory, entry, was);
      const copy: Copy = { entry, runs, metrics };
      next.set(sid, copy);
      if (this.deps.own(sid)) continue;
      const item = this.shown(factory, copy);
      actions.push({ type: 'sentinel_put', item, ...(entry.nextAt !== undefined ? { nextAt: entry.nextAt } : {}) }, { type: 'sentinel_trouble', id: sid, ...(entry.trouble ? { trouble: entry.trouble } : {}) });
      const gone = (was?.runs ?? []).filter((r) => !runs.some((x) => x.id === r.id)).map((r) => r.id);
      if (gone.length) actions.push({ type: 'sentinel_runs_gone', ids: gone });
      for (const run of fresh) actions.push({ type: 'sentinel_run', run });
      for (const [name, m] of Object.entries(metrics)) if (m !== was?.metrics[name]) actions.push({ type: 'sentinel_metric', metric: m });
      // The first copy of one is its history, not news.
      if (was) for (const run of fresh) if (!isLive(run.state) && !was.runs.some((r) => r.id === run.id && !isLive(r.state))) ended.push({ s: item, run, mine: entry.mine });
    }
    if (this.closed) return;
    const gone = [...had.keys()].filter((id) => !next.has(id));
    this.copies.set(factory, next);
    this.cached = undefined;
    this.save(factory);
    for (const id of gone) {
      this.filesOf(factory).remove(id);
      for (const r of had.get(id)!.runs) this.dropRun(factory, r.id);
      if (!this.deps.own(id)) actions.push({ type: 'sentinel_remove', id });
    }
    if (actions.length > BULK || (!had.size && next.size)) this.deps.showAll();
    else for (const a of actions) this.deps.dispatch(a);
    for (const id of [...next.keys(), ...gone]) this.deps.outputsChanged(id);
    // After a week away: each one's newest few, not every run it had.
    for (const { s, run, mine } of ended.filter((e, i) => e.mine && ended.slice(i + 1).filter((x) => x.s.id === e.s.id).length < EACH)) if (mine) this.deps.ran?.(s, run, this.readRun(factory, run.id)?.report);
    this.tell(factory, ended);
  }

  /** The runs it has there, in its order: the ones here as they are, the missing and the moved ones asked for. */
  private async takeRuns(factory: string, entry: SyncEntryOf, was: Copy | undefined): Promise<{ readonly runs: readonly RunSummary[]; readonly fresh: readonly RunSummary[] }> {
    const here = new Map((was?.runs ?? []).map((r) => [r.id, r]));
    const stamps = new Map((was?.entry.runs ?? []).map(([id, stamp]) => [id, stamp]));
    const wanted = entry.runs.filter(([id, stamp]) => ID.test(id) && (!here.has(id) || stamps.get(id) !== stamp)).map(([id]) => id);
    const fresh: RunSummary[] = [];
    for (let i = 0; i < wanted.length; i += SYNC_RUNS_MAX) {
      const got = SyncRuns.parse(await this.deps.call(factory, 'sentinel.syncRuns', [wanted.slice(i, i + SYNC_RUNS_MAX)])) as unknown as SyncedRun[];
      for (const { run, report, outputs } of got) {
        if (run.sentinelId !== entry.sentinel.id || !wanted.includes(run.id)) continue;
        // Where its report lies there means nothing here: its text came with it.
        const { report: _path, ...shown } = run;
        here.set(run.id, shown);
        fresh.push(shown);
        this.keepRun(factory, run.id, { ...(report !== undefined ? { report } : {}), ...(outputs ? { outputs: [...outputs] } : {}) });
      }
    }
    const ids = new Set(entry.runs.map(([id]) => id));
    for (const id of here.keys()) if (!ids.has(id)) this.dropRun(factory, id);
    return { runs: entry.runs.flatMap(([id]) => here.get(id) ?? []), fresh };
  }

  /** Each number whose last value is newer there: its lines since the last one here, each run's once. */
  private async takeMetrics(factory: string, entry: SyncEntryOf, was: Copy | undefined): Promise<Readonly<Record<string, MetricSeries>>> {
    const files = this.filesOf(factory);
    const sid = entry.sentinel.id;
    const at = new Map(was?.entry.metrics ?? []);
    const out: Record<string, MetricSeries> = {};
    for (const [name, last] of entry.metrics) {
      const kept = was?.metrics[name];
      if (kept && at.get(name) === last) {
        out[name] = kept;
        continue;
      }
      const lines = files.read(sid, name);
      const since = kept ? lines.at(-1)?.at : undefined;
      const got = (await this.deps.call(factory, 'sentinel.syncMetric', since === undefined ? [sid, name] : [sid, name, since])) as SyncedMetric;
      const key = (l: MetricLine): string => `${l.runId} ${l.at}`;
      const known = new Set(kept ? lines.map(key) : []);
      files.putAll(sid, name, [...(kept ? lines : []), ...got.lines.filter((l) => !known.has(key(l)))]);
      out[name] = { ...got.metric, sentinelId: sid, name };
    }
    return out;
  }

  /**
   * What ended there since the last look: each on its own while you're watching, one line for what you
   * missed. A sentinel that notifies nobody still says it failed, as it does here.
   */
  private tell(factory: string, ended: ReadonlyArray<{ readonly s: Sentinel; readonly run: RunSummary; readonly mine: boolean }>): void {
    const place = this.view(factory)?.name ?? 'the factory';
    const now = this.deps.now?.() ?? Date.now();
    const said = ended.filter(({ s, run }) => isToldOf(s, run));
    if (!said.length) return;
    if (said.length > EACH || said.some(({ run }) => now - (run.endedAt ?? now) > LATE_MS)) {
      const failed = said.filter(({ run }) => run.state === 'failed');
      const names = [...new Set((failed.length ? failed : said).map(({ s }) => s.name))];
      const body = `${said.length === 1 ? '1 run' : `${said.length} runs`}${failed.length ? `, ${failed.length} failed` : ', all fine'}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
      this.deps.notify({ kind: failed.length ? 'problems' : 'done', tag: 'sentinel', title: `Your whales ran on ${place} while you were away`, body, key: `factory-sentinels:${said.at(-1)!.run.id}` });
      return;
    }
    for (const { s, run } of said) {
      if (run.state === 'done' && s.notify === 'phone') continue;
      this.deps.notify({ kind: run.state === 'failed' ? 'problems' : 'done', tag: 'sentinel', title: `${place}: ${run.state === 'failed' ? `${s.name} failed` : s.name}`, body: run.headline || 'It ran', key: run.id });
    }
  }

  // ---- SentinelGuests

  state(): GuestState {
    if (this.cached) return this.cached;
    const items: Sentinel[] = [];
    const runs: RunSummary[] = [];
    const live: Record<string, { readonly stepId?: string; readonly state: RunSummary['state'] }> = {};
    const nextAt: Record<string, number> = {};
    const troubles: Record<string, string> = {};
    const metrics: Record<string, Readonly<Record<string, MetricSeries>>> = {};
    for (const [factory, copies] of this.copies) {
      for (const [id, copy] of copies) {
        if (this.deps.own(id)) continue;
        items.push(this.shown(factory, copy));
        const last = copy.runs.slice(-KEEP_IN_STATE);
        runs.push(...last);
        for (const r of last) {
          if (!isLive(r.state)) continue;
          const step = r.steps.find((s) => s.state === 'running')?.id;
          live[r.id] = { ...(step ? { stepId: step } : {}), state: r.state };
        }
        if (copy.entry.nextAt !== undefined) nextAt[id] = copy.entry.nextAt;
        if (copy.entry.trouble) troubles[id] = copy.entry.trouble;
        if (Object.keys(copy.metrics).length) metrics[id] = copy.metrics;
      }
    }
    return (this.cached = { items, runs, live, nextAt, troubles, metrics });
  }

  /** One of this computer's own came or went (a move): the copy of it hides or shows. */
  ownChanged(ids: readonly string[]): void {
    if (!ids.some((id) => [...this.copies.values()].some((c) => c.has(id)))) return;
    this.cached = undefined;
    queueMicrotask(() => !this.closed && this.deps.showAll());
  }

  find(ref: string): Sentinel | undefined {
    const { items } = this.state();
    return items.find((s) => s.id === ref) ?? items.find((s) => s.name.toLowerCase() === ref.trim().toLowerCase());
  }

  holds = (ref: string): boolean => this.whereIs(ref) !== undefined;

  runs(id: string): boolean {
    const s = this.find(id);
    return s?.from?.edit === true && !s.paused && s.id === id;
  }

  private whereIs(ref: string): { readonly factory: string; readonly copy: Copy; readonly run?: RunSummary } | undefined {
    for (const [factory, copies] of this.copies) {
      for (const [id, copy] of copies) {
        if (this.deps.own(id)) continue;
        if (id === ref) return { factory, copy };
        const run = copy.runs.find((r) => r.id === ref);
        if (run) return { factory, copy, run };
      }
    }
    return undefined;
  }

  metricRead(id: string, name: string, since?: number): { readonly metric: MetricSeries; readonly lines: readonly MetricLine[] } {
    const at = this.whereIs(id);
    const metrics = at?.copy.metrics ?? {};
    const metric = metrics[name] ?? Object.values(metrics).find((m) => m.label.toLowerCase() === name.trim().toLowerCase());
    if (!at || !metric) throw new Error(`“${at?.copy.entry.sentinel.name ?? id}” keeps no number called ${name}`);
    return { metric, lines: this.filesOf(at.factory).read(id, metric.name, since) };
  }

  output(sentinelId: string, stepId: string): StepOutput | undefined {
    const at = this.whereIs(sentinelId);
    const step = at?.copy.entry.sentinel.steps.find((s) => s.id === stepId);
    if (!at || !step || !OUTPUT_STEP_KINDS.has(step.kind)) return undefined;
    for (const run of [...at.copy.runs].reverse()) {
      const n = run.steps.findIndex((s) => s.id === stepId);
      const st = run.steps[n];
      if (isLive(run.state) || st?.state !== 'done') continue;
      const text = this.readRun(at.factory, run.id)?.outputs?.[n];
      if (!text?.trim()) continue;
      return { runId: run.id, at: st.endedAt ?? run.startedAt, format: outputFormat(text, step.kind), text: text.slice(0, STEP_OUTPUT_IN_STATE), ...(text.length >= STEP_OUTPUT_IN_STATE ? { cut: true } : {}) };
    }
    return undefined;
  }

  async call<M extends SentinelMethod>(method: M, args: Args<M>): Promise<unknown> {
    const ref = String((args as readonly unknown[])[0]);
    const at = this.whereIs(ref);
    if (!at) throw new Error(`There's no whale ${ref}`);
    const { factory, copy, run } = at;
    const view = this.view(factory);
    const place = view?.name ?? 'the factory';
    switch (method) {
      case 'sentinel.runs':
        return [...copy.runs].reverse();
      case 'sentinel.metricRead': {
        const [, name, since] = args as Args<'sentinel.metricRead'>;
        return this.metricRead(ref, name, since);
      }
      case 'sentinel.runGet':
        // Whoever may change it reads it whole from the factory while it answers; else what came with the copy
        // (a run from before it was unlocked is its owner's alone: the factory refuses it).
        if (mayEdit(copy.entry) && view?.online) {
          try {
            return await this.deps.call(factory, method, args);
          } catch {
            // Went offline just now.
          }
        }
        return this.keptDetail(factory, copy, run!);
      default:
    }
    if (OPENS_THERE.has(method)) throw new Error(`Its files are on ${place}: open them from there`);
    if (!mayEdit(copy.entry)) throw new Error(`“${copy.entry.sentinel.name}” is ${copy.entry.owner || 'a teammate'}’s, on ${place}, and it is locked: only they change it or run it`);
    if (!view?.online) throw new Error(`${place} can’t be reached now, and “${copy.entry.sentinel.name}” is on it. Nothing changed.`);
    const value = await this.deps.call(factory, method, method === 'sentinel.update' ? this.updateThere(args as Args<'sentinel.update'>, copy.entry) : args).catch(async (err: unknown) => {
      // Someone else changed it, or it was locked just now: what's here is old.
      await this.sync(factory).catch(() => this.later(factory));
      throw err;
    });
    // Shown at once here, not with the factory's next word. The change itself went through whatever this does.
    if (!READS.has(method)) await this.sync(factory).catch(() => this.later(factory));
    const id = method === 'sentinel.duplicate' ? (value as Sentinel).id : copy.entry.sentinel.id;
    return RETURNS_IT.has(method) ? (this.find(id) ?? value) : value;
  }

  factories = (): readonly string[] => this.deps.factories().map((f) => f.name);

  async createOn(name: string, draft: SentinelDraft, access: SentinelAccess): Promise<Sentinel> {
    const views = this.deps.factories();
    const f = views.find((x) => x.name.toLowerCase() === name.trim().toLowerCase()) ?? views.find((x) => x.id === name);
    if (!f) throw new Error(views.length ? `You’re not in a factory called ${name}. Yours: ${views.map((x) => x.name).join(', ')}` : 'You’re not in a factory yet: join one first');
    if (!f.online) throw new Error(`${f.name} can’t be reached now. Nothing was made.`);
    if (!f.sentinels) throw new Error(`${f.name} runs a Beluga from before whales ran there for each member: an admin updates it first (its page, ••• › Update Beluga)`);
    const { projectId } = draft;
    const project = projectId ? this.projectThere(projectId) : undefined;
    const made = (await this.deps.call(f.id, 'sentinel.create', [{ ...draft, ...(project ? { projectId: project } : {}) }]).catch((err: unknown) => {
      if (project && err instanceof Error && err.message.includes('no project')) throw new Error(`${f.name} doesn’t have the project ${project} yet. New Whale with Runs on ${f.name} gets it ready there; or an admin adds it on its page, under Set Up`);
      throw err;
    })) as Sentinel;
    if (access !== 'private') await this.deps.call(f.id, 'factory.access.set', [f.id, { kind: 'sentinel', id: made.id }, access]);
    await this.sync(f.id);
    return this.find(made.id) ?? made;
  }

  async setLock(id: string, unlocked: boolean): Promise<void> {
    const at = this.whereIs(id);
    if (!at) throw new Error(`There's no whale ${id}`);
    await this.deps.call(at.factory, 'factory.access.set', [at.factory, { kind: 'sentinel', id: at.copy.entry.sentinel.id }, unlocked ? 'open' : 'claimed']);
    await this.sync(at.factory).catch(() => this.later(at.factory));
  }

  // ---- shown and kept

  /** A copy as the screens get it: in this computer's own project when it has it, and where it runs. */
  private shown(factory: string, { entry }: Copy): Sentinel {
    const { projectId: _p, askedBy: _a, away: _w, from: _f, ...rest } = entry.sentinel;
    const projectId = this.projectHere(entry.project);
    return {
      ...rest,
      ...(projectId ? { projectId } : {}),
      from: { factory, name: this.view(factory)?.name ?? 'Factory', mine: entry.mine, edit: mayEdit(entry), owner: entry.own ? (this.view(factory)?.name ?? 'The factory') : entry.owner, ...(entry.own ? { own: true as const } : {}), access: entry.access, ...(entry.project ? { project: entry.project.name } : {}), ...(entry.runsWith ? { runsWith: entry.runsWith } : {}) },
    };
  }

  private projectHere(ref: SyncEntryOf['project']): string | undefined {
    if (!ref) return undefined;
    const all = this.deps.projects();
    return (ref.origin ? all.find((p) => p.origin && sameRepo(p.origin, ref.origin!)) : undefined)?.id ?? all.find((p) => p.name === ref.name)?.id;
  }

  /** The factory's project is found by its name: its id there means nothing here, and ours nothing there. */
  private projectThere(projectId: string): string {
    return this.deps.projects().find((p) => p.id === projectId)?.name ?? projectId;
  }

  /** `base`: what this change was made from, where others may change it too. */
  private updateThere([id, patch]: Args<'sentinel.update'>, { access, sentinel }: SyncEntryOf): Args<'sentinel.update'> {
    return [id, { ...patch, ...(patch.projectId ? { projectId: this.projectThere(patch.projectId) } : {}), ...(access === 'open' ? { base: sentinel.updatedAt } : {}) }];
  }

  private keptDetail(factory: string, { entry, runs }: Copy, run: RunSummary): RunDetail {
    const kept = this.readRun(factory, run.id);
    const summary = runs.find((r) => r.id === run.id) ?? run;
    return {
      run: { ...summary, steps: summary.steps.map((st, i) => ({ ...st, ...(kept?.outputs?.[i] ? { output: kept.outputs[i]! } : {}) })) },
      sentinel: { id: entry.sentinel.id, name: entry.sentinel.name },
      ...(kept?.report !== undefined ? { report: kept.report } : {}),
    };
  }

  private folder = (factory: string): string | null => (this.deps.dir ? path.join(this.deps.dir, factory.slice(0, 16)) : null);

  private filesOf(factory: string): MetricFiles {
    const had = this.files.get(factory);
    if (had) return had;
    const made = new MetricFiles(this.folder(factory), this.deps.now ?? Date.now);
    this.files.set(factory, made);
    return made;
  }

  private load(factory: string): void {
    const dir = this.folder(factory);
    const kept = dir ? KeptFile.safeParse(readJson(path.join(dir, 'copies.json'))) : undefined;
    const copies = new Map((kept?.success ? (kept.data.items as unknown as Copy[]) : []).map((c) => [c.entry.sentinel.id, c]));
    this.copies.set(factory, copies);
    this.cached = undefined;
    if (copies.size) this.deps.showAll();
  }

  private save(factory: string): void {
    const dir = this.folder(factory);
    if (dir) writeJson(path.join(dir, 'copies.json'), { v: 1, items: [...(this.copies.get(factory)?.values() ?? [])] });
  }

  private runFile = (factory: string, runId: string): string | undefined => {
    const dir = this.folder(factory);
    return dir && ID.test(runId) ? path.join(dir, 'runs', `${runId}.json`) : undefined;
  };

  private keepRun(factory: string, runId: string, kept: KeptRun): void {
    const file = this.runFile(factory, runId);
    if (!file) return void this.memory.set(`${factory} ${runId}`, kept);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeJson(file, kept);
  }

  private readRun(factory: string, runId: string): KeptRun | undefined {
    const file = this.runFile(factory, runId);
    if (!file) return this.memory.get(`${factory} ${runId}`);
    const parsed = KeptRun.safeParse(readJson(file));
    return parsed.success ? parsed.data : undefined;
  }

  private dropRun(factory: string, runId: string): void {
    const file = this.runFile(factory, runId);
    if (file) rmSync(file, { force: true });
    else this.memory.delete(`${factory} ${runId}`);
  }

  /** You left the factory: its copies go from here. */
  private forget(factory: string): void {
    const ids = [...(this.copies.get(factory)?.keys() ?? [])];
    this.copies.delete(factory);
    this.files.delete(factory);
    this.revs.delete(factory);
    this.cached = undefined;
    const dir = this.folder(factory);
    if (dir) rmSync(dir, { recursive: true, force: true });
    for (const id of ids) if (!this.deps.own(id)) this.deps.dispatch({ type: 'sentinel_remove', id });
  }
}

const mayEdit = (e: Pick<SyncEntryOf, 'mine' | 'access' | 'edit'>): boolean => e.mine || e.edit === true || e.access === 'open';

/** Calls that open a file in an app or a folder: that computer's, not this one's. */
const OPENS_THERE: ReadonlySet<string> = new Set(['sentinel.documentOpen', 'sentinel.storageOpen', 'sentinel.runFileOpen', 'sentinel.dataExport', 'sentinel.dataReveal', 'sentinel.filesReveal']);
const READS: ReadonlySet<string> = new Set(['sentinel.document', 'sentinel.storageDocument', 'sentinel.signStorage', 'sentinel.dataList', 'sentinel.file', 'sentinel.runFile', 'sentinel.webhookUrl', 'sentinel.webhookCopied', 'sentinel.webhookAddress', 'sentinel.webhookAddressSet', 'sentinel.moveCheck', 'sentinel.movePack']);
/** Calls that answer the sentinel itself: answered as this computer shows it. */
const RETURNS_IT: ReadonlySet<string> = new Set(['sentinel.update', 'sentinel.pause', 'sentinel.duplicate']);

