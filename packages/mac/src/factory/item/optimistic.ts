import type { FactoryView } from '@beluga/shared/factory.js';
import { type FactoryChange, applyChange as applied, changeShows as shows } from '@beluga/shared/factory-changes.js';

export { type FactoryChange, changeOf } from '@beluga/shared/factory-changes.js';

/**
 * Every factory action shows at once (BLG-1676): the one helper for start, Delete, Archive, access,
 * claim, release, knock, move and stop. It applies the change to the factories you see at once,
 * marks it pending, and waits. The factory's answer and then its pushed view (the factory link,
 * BLG-1640) confirm it. A refusal, a dropped link or no answer in time takes it back and says why.
 * No React here: the screens read it through factories.ts (useFactories, usePendingFactory).
 */

export interface PendingFactoryAction {
  readonly seq: number;
  readonly factory: string;
  readonly change: FactoryChange;
  /** sent: waiting on the call; answered: the factory said yes, waiting for its view to agree. */
  readonly state: 'sent' | 'answered';
  readonly until: number;
}

export interface OptimisticOptions {
  readonly now?: () => number;
  /** How long the factory has to answer before the change is taken back. */
  readonly answerMs?: number;
  /** How long an answered change is held while the factory's view catches up. */
  readonly holdMs?: number;
  /** Where a refusal or a timeout is said (a toast). */
  readonly onError: (text: string) => void;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
}

const ANSWER_MS = 15_000;
const HOLD_MS = 5_000;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class OptimisticActions {
  private list: readonly PendingFactoryAction[] = [];
  private seq = 0;
  private views: readonly FactoryView[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly opts: OptimisticOptions) {}

  /**
   * Run an action on a factory: its change shows now; the call's answer is returned (undefined: it
   * was refused, and taken back). `quiet`: the caller says a refusal itself (a screen's own toast).
   */
  async run(factory: string, change: FactoryChange, act: () => Promise<unknown>, opts: { readonly quiet?: boolean } = {}): Promise<unknown> {
    const seq = ++this.seq;
    this.set([...this.list, { seq, factory, change, state: 'sent', until: this.now() + (this.opts.answerMs ?? ANSWER_MS) }]);
    let late = false;
    const timer = new Promise<never>((_, reject) =>
      this.timer(() => {
        late = true;
        reject(new Error('The factory didn’t answer in time, so it’s back as it was.'));
      }, this.opts.answerMs ?? ANSWER_MS),
    );
    try {
      const value = await Promise.race([act(), timer]);
      this.answered(seq);
      return value;
    } catch (err) {
      this.drop(seq);
      if (!opts.quiet || late) this.opts.onError(errorText(err) || 'The factory refused it.');
      return undefined;
    }
  }

  /** The factories as you should see them: the factory's views with every pending change on them. */
  overlay(views: readonly FactoryView[]): readonly FactoryView[] {
    if (!this.list.length) return views;
    return views.map((v) => this.list.filter((p) => p.factory === v.id).reduce((acc, p) => applied(acc, p.change), v));
  }

  /** The factories' views as the daemon pushed them: answered changes they show are done. */
  heard(views: readonly FactoryView[]): void {
    this.views = views;
    this.settle();
  }

  /** Whether an item (or the whole factory, without `id`) has an action pending. */
  pending(factory: string, id?: string): boolean {
    return this.list.some((p) => p.factory === factory && (id === undefined || ('id' in p.change && p.change.id === id) || (p.change.kind === 'task' && p.change.key === id)));
  }

  all(): readonly PendingFactoryAction[] {
    return this.list;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private answered(seq: number): void {
    const until = this.now() + (this.opts.holdMs ?? HOLD_MS);
    this.set(this.list.map((p) => (p.seq === seq ? { ...p, state: 'answered', until } : p)));
    this.settle();
    // Held no longer than this: the factory said yes, and its view (whatever it shows by then) wins.
    this.timer(() => this.drop(seq), this.opts.holdMs ?? HOLD_MS);
  }

  private settle(): void {
    const done = this.list.filter((p) => {
      if (p.state !== 'answered') return false;
      const view = this.views.find((v) => v.id === p.factory);
      return view !== undefined && shows(view, p.change);
    });
    if (done.length) this.set(this.list.filter((p) => !done.includes(p)));
  }

  private drop(seq: number): void {
    if (this.list.some((p) => p.seq === seq)) this.set(this.list.filter((p) => p.seq !== seq));
  }

  private set(next: readonly PendingFactoryAction[]): void {
    this.list = next;
    for (const l of [...this.listeners]) l();
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private timer(fn: () => void, ms: number): void {
    if (this.opts.setTimer) {
      this.opts.setTimer(fn, ms);
      return;
    }
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
  }
}

/** The factory screen's methods the helper takes (the rest go straight through). */
export const SCREEN_ACTIONS: ReadonlySet<string> = new Set(['workspaces.archive', 'workspaces.remove', 'workspaces.moveDone', 'session.stopAgent', 'workspaces.startWorktree', 'board.start']);
