import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJson } from '../../net/mesh/files.js';
import type { AwayThread } from '../../shared/threads.js';
import type { TaskPlace, TaskPlaces } from '../board/task-places.js';
import type { Store } from '../store.js';
import { threadBatchLine, threadBatchPrompt, threadEndOf } from './model.js';

/**
 * Threads on other places, followed from here (BLG-1683). The records are kept on disk (a restart
 * goes on following them) and in the store (the Threads panel lists them). Every little while each
 * running one's turn is asked over its place's link (threads.turn); once it ended, its answer goes
 * to the parent chat as a local thread's does, when the parent isn't at work. Stop reaches it there.
 * A place that is offline or doesn't answer is asked again later; nothing is lost meanwhile.
 */

const POLL_MS = 15_000;
const MAX_KEPT = 200;

const Saved = z.array(
  z
    .object({
      id: z.string().max(100),
      parent: z.string().max(400),
      place: z.string().max(200),
      placeName: z.string().max(200),
      worktree: z.string().max(200),
      title: z.string().max(200),
      task: z.string().max(40_000),
      agent: z.string().max(80).optional(),
      model: z.string().max(200).optional(),
      startedAt: z.number(),
      state: z.enum(['running', 'done', 'failed', 'stopped', 'interrupted']),
      outcome: z.object({ summary: z.string(), at: z.number(), delivered: z.boolean() }).optional(),
      stopped: z.object({ by: z.enum(['person', 'agent']), at: z.number() }).optional(),
    })
    .passthrough(),
);

export interface AwayFollowDeps {
  readonly store: Store;
  readonly places?: TaskPlaces;
  /** Where the records are kept (none: memory only). */
  readonly file?: string;
  /** The parent chat is at work now: its results wait. */
  readonly busy: (parent: string) => boolean;
  readonly wake: (parent: string, prompt: string, line: string, requestId: string) => void;
  readonly pollMs?: number;
  readonly now?: () => number;
}

export class AwayFollower {
  private list: AwayThread[];
  private timer: NodeJS.Timeout | undefined;
  private checking = false;

  constructor(private readonly deps: AwayFollowDeps) {
    const saved = deps.file ? Saved.safeParse(readJson(deps.file)) : undefined;
    this.list = saved?.success ? (saved.data as AwayThread[]) : [];
    this.publish();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private publish(): void {
    this.deps.store.dispatch({ type: 'away_threads', threads: this.list });
  }

  private save(): void {
    if (this.deps.file) writeJson(this.deps.file, this.list);
    this.publish();
  }

  private set(id: string, patch: Partial<AwayThread>): void {
    this.list = this.list.map((t) => (t.id === id ? { ...t, ...patch } : t));
    this.save();
  }

  all(): readonly AwayThread[] {
    return this.list;
  }

  under(parent: string): readonly AwayThread[] {
    return this.list.filter((t) => t.parent === parent);
  }

  find(id: string): AwayThread | undefined {
    return this.list.find((t) => t.id === id);
  }

  add(t: AwayThread): void {
    // The newest kept; finished and delivered ones go first when there are too many.
    const next = [...this.list, t];
    const extra = next.length - MAX_KEPT;
    this.list = extra > 0 ? next.filter((x, i) => !(i < extra && x.state !== 'running' && x.outcome?.delivered)) : next;
    this.save();
  }

  private placeOf(t: AwayThread): TaskPlace | undefined {
    const at = this.deps.places?.resolve(t.place);
    return at && at !== 'here' ? at : undefined;
  }

  /** Stop it there (a person's Stop from the panel, or the parent's agent) → words. */
  async stop(id: string, by: 'person' | 'agent'): Promise<string> {
    const t = this.find(id);
    if (!t) throw new Error(`There is no thread "${id}".`);
    if (t.state !== 'running') return `"${t.title}" on ${t.placeName} is not running (${t.state}).`;
    const place = this.placeOf(t);
    if (!place?.online || !this.deps.places?.stopRun) throw new Error(`${t.placeName} is offline now, so its thread can’t be stopped yet.`);
    await this.deps.places.stopRun(place, t.worktree);
    this.set(id, { stopped: { by, at: this.now() } });
    return `Stopped "${t.title}" on ${t.placeName}. Its result comes back once that place says the turn ended.`;
  }

  /** One pass: ask each running one there, then deliver what ended. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const t of this.list.filter((x) => x.state === 'running')) await this.follow(t).catch(() => undefined);
      this.deliver();
    } finally {
      this.checking = false;
    }
  }

  private async follow(t: AwayThread): Promise<void> {
    const place = this.placeOf(t);
    if (!place?.online || !this.deps.places?.turn) return;
    const turn = await this.deps.places.turn(place, t.worktree);
    if (turn.gone) return this.set(t.id, { state: 'interrupted', outcome: { summary: `Its chat on ${t.placeName} is gone (archived or deleted there).`, at: this.now(), delivered: false } });
    if (turn.running || !turn.end) return;
    const end = threadEndOf(turn.end.status, turn.end.text);
    if (!end) return;
    this.set(t.id, { state: t.stopped && end.state === 'failed' ? 'stopped' : end.state, outcome: { summary: end.summary, at: this.now(), delivered: false } });
  }

  /** Each parent at rest gets its ended threads' answers, in one message. */
  private deliver(): void {
    const due = this.list.filter((t) => t.state !== 'running' && t.outcome && !t.outcome.delivered && t.stopped?.by !== 'person');
    const parents = [...new Set(due.map((t) => t.parent))];
    for (const parent of parents) {
      if (this.deps.busy(parent)) continue;
      const mine = due.filter((t) => t.parent === parent);
      const results = mine.map((t) => ({ id: t.id, title: `${t.title} (on ${t.placeName})`, agent: t.agent ?? 'default agent', state: t.state as Exclude<AwayThread['state'], 'running'>, summary: t.outcome!.summary }));
      this.list = this.list.map((t) => (mine.includes(t) ? { ...t, outcome: { ...t.outcome!, delivered: true } } : t));
      this.save();
      this.deps.wake(parent, threadBatchPrompt(results), threadBatchLine(results), randomUUID());
    }
    // A person's Stop: nothing wakes the parent; the record says it ended.
    for (const t of this.list.filter((x) => x.stopped?.by === 'person' && x.state !== 'running' && x.outcome && !x.outcome.delivered)) this.set(t.id, { outcome: { ...t.outcome!, delivered: true } });
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), this.deps.pollMs ?? POLL_MS);
    this.timer.unref?.();
    void this.check();
  }

  stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
