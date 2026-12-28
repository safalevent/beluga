import { createHash } from 'node:crypto';
import { readdir, stat, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { readNewest, saveSoon, savedFile } from './place-file.js';
import { type StepPage, type StepRecord, sizeOf, summaryOf } from '../shared/steps.js';

/**
 * Where the details of Claude's steps live (see shared/steps.ts): beside the chat, never in it.
 * The chat item keeps its one-line steps as before; this keeps, per run, every step's record
 * (input, output, thinking), in memory for recent runs and on disk (bounded) so a card can be
 * opened again after Beluga restarts. Only ever read by screens on this computer
 * (`agent.steps`, `agent.step`); nothing here is sent to anyone.
 */

/** Steps kept per run (the oldest drop off). */
export const MAX_RUN_STEPS = 500;
/** Characters of details kept per run; past it the oldest steps lose their details (not their line). */
export const MAX_RUN_CHARS = 3_000_000;
/** Runs kept in memory. */
const MEMORY_RUNS = 40;
/**
 * Characters of details kept in memory across runs when they're saved to disk: past it the
 * least recently used runs are written and let go (read back from disk when a card opens them).
 */
export const MEMORY_CHARS = 12_000_000;
/** Runs kept on disk (the oldest files go). */
const DISK_RUNS = 300;
/** A run's file is written this long after its last change (and right away when it ends). */
const SAVE_DELAY_MS = 2_000;
/** Old runs' files are cleared out at most this often. */
const PRUNE_EVERY_MS = 60_000;

interface Run {
  readonly key: string;
  readonly order: string[];
  readonly records: Map<string, StepRecord>;
  chars: number;
  version: number;
  timer?: NodeJS.Timeout;
  /** The version its file has, or gets next (none: not written yet). */
  saved?: number;
}

const fileName = (key: string): string => `${createHash('sha1').update(key).digest('hex')}.json`;

export class StepBook {
  private readonly runs = new Map<string, Run>();

  /** `dir`: where runs are saved (none: memory only). */
  constructor(private readonly dir?: string) {}

  /** Add a step or replace it with a newer version of itself. */
  put(key: string, record: StepRecord): void {
    const run = this.run(key, true)!;
    const old = run.records.get(record.id);
    if (old) run.chars -= sizeOf(old);
    else run.order.push(record.id);
    run.records.set(record.id, record);
    run.chars += sizeOf(record);
    this.trim(run);
    run.version++;
    this.scheduleSave(run);
  }

  /** Replace a run's steps (a conversation imported from Claude Code). */
  putAll(key: string, records: readonly StepRecord[]): void {
    const run = this.run(key, true)!;
    run.order.splice(0);
    run.records.clear();
    run.chars = 0;
    for (const r of records) {
      run.order.push(r.id);
      run.records.set(r.id, r);
      run.chars += sizeOf(r);
    }
    this.trim(run);
    run.version++;
    this.scheduleSave(run);
  }

  has(key: string): boolean {
    return Boolean(this.run(key, false));
  }

  /** A run's steps with their details, in order (none: not kept here any more). */
  records(key: string): readonly StepRecord[] {
    const run = this.run(key, false);
    return run ? run.order.map((id) => run.records.get(id)!) : [];
  }

  /** The run's steps, light. `after`: the version you have (unchanged: nothing is sent again). */
  page(key: string, after?: number): StepPage {
    const run = this.run(key, false);
    if (!run) return { steps: [], version: 0, missing: true };
    if (after !== undefined && after === run.version) return { steps: [], version: run.version, unchanged: true };
    return { steps: run.order.map((id) => summaryOf(run.records.get(id)!)), version: run.version };
  }

  /** One step with its details. */
  get(key: string, stepId: string): StepRecord | undefined {
    return this.run(key, false)?.records.get(stepId);
  }

  /** Write a run without waiting any longer (it ended). */
  flush(key: string): void {
    const run = this.runs.get(key);
    if (!run) return;
    clearTimeout(run.timer);
    run.timer = undefined;
    this.save(run);
  }

  /** Write everything waiting (Beluga is quitting). */
  flushAll(): void {
    for (const key of this.runs.keys()) this.flush(key);
  }

  private run(key: string, create: boolean): Run | undefined {
    let run = this.runs.get(key) ?? this.load(key);
    if (!run && create) run = { key, order: [], records: new Map(), chars: 0, version: 0 };
    if (!run) return undefined;
    // Most recently used last: the first one is the one to forget.
    this.runs.delete(key);
    this.runs.set(key, run);
    while (this.runs.size > MEMORY_RUNS || (this.dir && this.runs.size > 1 && this.memoryChars() > MEMORY_CHARS)) {
      const [oldest] = this.runs.values();
      if (!oldest) break;
      this.flush(oldest.key);
      this.runs.delete(oldest.key);
    }
    return run;
  }

  private memoryChars(): number {
    let n = 0;
    for (const run of this.runs.values()) n += run.chars;
    return n;
  }

  private trim(run: Run): void {
    while (run.order.length > MAX_RUN_STEPS) {
      const id = run.order.shift()!;
      run.chars -= sizeOf(run.records.get(id)!);
      run.records.delete(id);
    }
    // Too much detail: the oldest steps keep their line, not their input and output.
    for (const id of run.order) {
      if (run.chars <= MAX_RUN_CHARS) break;
      const r = run.records.get(id)!;
      if (r.output === undefined && r.input === undefined && r.text === undefined && r.app?.structuredContent === undefined && r.app?.resultMeta === undefined) continue;
      // An app keeps where it's drawn from, not its result.
      const app = r.app ? { app: { server: r.app.server, tool: r.app.tool, resourceUri: r.app.resourceUri } } : {};
      const light = { ...summaryOf(r), truncated: true, ...(r.isError ? { isError: true } : {}), ...app };
      run.chars += sizeOf(light) - sizeOf(r);
      run.records.set(id, light);
    }
  }

  private scheduleSave(run: Run): void {
    if (!this.dir || run.timer) return;
    run.timer = setTimeout(() => {
      run.timer = undefined;
      if (run.saved !== run.version) this.save(run);
    }, SAVE_DELAY_MS);
    run.timer.unref?.();
  }

  private prunedAt = 0;

  private text(run: Run): string {
    return JSON.stringify({ key: run.key, version: run.version, steps: run.order.map((id) => run.records.get(id)) });
  }

  /** Off the daemon's thread (BLG-407): one write per run at a time, changes meanwhile go right after it. */
  private save(run: Run): void {
    if (!this.dir) return;
    const file = path.join(this.dir, fileName(run.key));
    const write = (): void => {
      run.saved = run.version;
      saveSoon(file, () => this.text(run));
      savedFile(file).then(() => this.pruneSoon(), () => undefined);
    };
    if (run.saved !== run.version) return write();
    // The file has this version: only its time is brought up to now, as the oldest files are the ones to go.
    const now = new Date();
    void utimes(file, now, now).catch(write);
  }

  private load(key: string): Run | undefined {
    if (!this.dir) return undefined;
    try {
      const data = JSON.parse(readNewest(path.join(this.dir, fileName(key)))) as { key?: string; version?: number; steps?: StepRecord[] };
      if (data.key !== key || !Array.isArray(data.steps)) return undefined;
      const steps = data.steps.filter((r): r is StepRecord => Boolean(r && typeof r.id === 'string' && typeof r.title === 'string'));
      const version = data.version ?? 1;
      return { key, order: steps.map((r) => r.id), records: new Map(steps.map((r) => [r.id, r])), chars: steps.reduce((n, r) => n + sizeOf(r), 0), version, ...(data.version !== undefined ? { saved: version } : {}) };
    } catch {
      return undefined;
    }
  }

  /** Clear out the oldest runs' files, at most once a minute (BLG-407), off the daemon's thread. */
  private pruneSoon(): void {
    if (!this.dir || Date.now() - this.prunedAt < PRUNE_EVERY_MS) return;
    this.prunedAt = Date.now();
    void this.prune().catch(() => undefined);
  }

  private async prune(): Promise<void> {
    const dir = this.dir!;
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
    if (files.length <= DISK_RUNS) return;
    const dated = (await Promise.all(files.map(async (f) => ({ f, t: await stat(path.join(dir, f)).then((s) => s.mtimeMs, () => undefined) }))))
      .filter((d): d is { f: string; t: number } => d.t !== undefined)
      .sort((a, b) => a.t - b.t);
    // Each only if it wasn't written since it was looked at.
    for (const { f, t } of dated.slice(0, dated.length - DISK_RUNS)) {
      const file = path.join(dir, f);
      await stat(file).then((s) => (s.mtimeMs === t ? unlink(file) : undefined)).catch(() => undefined);
    }
  }
}

/** The book key for a run of your Claude (request ids are unique). */
export const runKey = (requestId: string): string => `run:${requestId}`;
/** The book key for a turn imported from a Claude Code transcript (its id is only unique within that transcript). */
export const importedKey = (sessionId: string, itemId: string): string => `imp:${sessionId}:${itemId}`;
