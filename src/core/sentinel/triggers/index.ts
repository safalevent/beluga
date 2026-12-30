import type { Sentinel, Trigger, WebhookState } from '../model.js';
import { startBeluga } from './beluga.js';
import { startComputer } from './computer.js';
import { startCalendar } from './calendar.js';
import { startGitHub } from './github.js';
import { startLinear } from './linear.js';
import { startMail } from './mail.js';
import { startPlastic } from './plastic.js';
import { startSentry } from './sentry.js';
import { startStripe } from './stripe.js';
import { type TriggerContext, type TriggerDeps, type TriggerEvent, isObj, remember, startPolling, str } from './types.js';
import { startUptime } from './uptime.js';
import { type HookCursor, isHookCursor, lookMissed } from './webhook-missed.js';
import { type HookOf, WebhookHub } from './webhook.js';

/**
 * The event triggers' coordinator: each sentinel that's on with an event trigger has its watcher
 * running (a poller, a listener, or its place on the webhook server), started when it's made or
 * turned on, restarted when its trigger or project changes, stopped when it's paused or deleted,
 * and all of them stopped with the daemon.
 */

export const EVENT_KINDS: ReadonlySet<Trigger['kind']> = new Set(['beluga', 'github', 'stripe', 'uptime', 'sentry', 'webhook', 'plastic', 'computer', 'linear', 'mail', 'calendar']);
export const isEventTrigger = (t: Trigger): boolean => EVENT_KINDS.has(t.kind);

export interface TriggersHost {
  readonly deps: TriggerDeps;
  readonly cursor: (sentinelId: string) => unknown;
  readonly saveCursor: (sentinelId: string, cursor: unknown) => void;
  readonly fire: (sentinelId: string, event: TriggerEvent) => void;
  /** A webhook's post, kept before it is answered (false: it couldn't be). `live`: it came to the address in use, not from what GitHub kept. */
  readonly accept: (sentinelId: string, event: TriggerEvent, live: boolean) => boolean;
  readonly trouble: (sentinelId: string, words: string | undefined) => void;
  readonly webhookState: (state: WebhookState) => void;
  /** A webhook sentinel's secret, and Stripe's signing secret for its project. */
  readonly hook: (sentinelId: string) => HookOf | undefined;
}

/** GitHub is asked for what it couldn't deliver a moment after a start, then now and then (a computer that slept, an address that changed). */
const MISSED_FIRST_MS = 30_000;
const MISSED_EVERY_MS = 15 * 60_000;

/** What makes a watcher different: a change here restarts it. */
const keyOf = (s: Sentinel): string => JSON.stringify({ t: s.trigger, p: s.projectId ?? null });

export class Triggers {
  private readonly running = new Map<string, { readonly key: string; readonly stop: () => void; readonly token: object }>();
  readonly webhooks: WebhookHub;
  private closed = false;
  /** Webhook sentinels whose missed posts GitHub gives back. */
  private readonly refetched = new Set<string>();

  constructor(private readonly host: TriggersHost) {
    this.webhooks = new WebhookHub({
      hook: (id) => host.hook(id),
      fire: (id, e) => this.posted(id, e, true),
      onState: (st) => host.webhookState(st),
      ...(host.deps.address ? { tunnel: host.deps.address.open, way: () => host.deps.address!.choice(), rested: () => host.deps.address!.rest() } : host.deps.tunnel ? { tunnel: host.deps.tunnel } : {}),
      ...(host.deps.now ? { now: host.deps.now } : {}),
      ...(host.deps.log ? { log: host.deps.log } : {}),
    });
  }

  /** The sentinels now: what should watch does, what shouldn't stops. */
  sync(items: readonly Sentinel[]): void {
    if (this.closed) return;
    const want = new Map(items.filter((s) => !s.paused && isEventTrigger(s.trigger)).map((s) => [s.id, s]));
    for (const [id, r] of this.running) {
      const s = want.get(id);
      if (s && keyOf(s) === r.key) continue;
      r.stop();
      this.running.delete(id);
      this.host.trouble(id, undefined);
    }
    for (const [id, s] of want) {
      if (this.running.has(id)) continue;
      const token = {};
      this.running.set(id, { key: keyOf(s), token, stop: () => undefined });
      const stop = this.start(s, token);
      const r = this.running.get(id);
      if (r?.token === token) this.running.set(id, { ...r, stop });
      else stop();
    }
  }

  /** Which sentinels watch now (the tests). */
  watching = (): string[] => [...this.running.keys()];

  stopAll(): void {
    this.closed = true;
    for (const r of this.running.values()) r.stop();
    this.running.clear();
    this.webhooks.close();
  }

  /** Whether GitHub gives this one what it couldn't deliver (found out at the first look). */
  refetches = (id: string): boolean => this.refetched.has(id);

  private posted(id: string, e: TriggerEvent, live: boolean): boolean {
    if (!this.host.accept(id, e, live)) return false;
    const guid = isObj(e.payload) && isObj(e.payload.headers) ? str(e.payload.headers['x-github-delivery']) : undefined;
    const cursor = this.host.cursor(id);
    if (guid && isHookCursor(cursor)) this.host.saveCursor(id, { ...cursor, seen: remember(cursor.seen, [guid]) });
    return true;
  }

  private hookStop(id: string, stopMissed: (() => void) | undefined): () => void {
    return () => {
      stopMissed?.();
      this.refetched.delete(id);
      this.webhooks.remove(id);
      // Turned off, what comes meanwhile isn't missed. Beluga closing keeps the place.
      if (!this.closed && this.host.cursor(id) !== undefined) this.host.saveCursor(id, undefined);
    };
  }

  private startMissed(s: Sentinel, live: () => boolean): (() => void) | undefined {
    const { gh, repoOf, now = Date.now } = this.host.deps;
    if (!isHookCursor(this.host.cursor(s.id))) this.host.saveCursor(s.id, { since: now(), seen: [] } satisfies HookCursor);
    if (!gh || !repoOf || !s.projectId) return undefined;
    const projectId = s.projectId;
    const look = async (): Promise<undefined> => {
      const repo = await repoOf(projectId);
      const hook = this.host.hook(s.id);
      const cursor = this.host.cursor(s.id);
      if (!repo || !hook || !live() || !isHookCursor(cursor)) return undefined;
      // Without the access it needs (an admin of the repository) this isn't offered, and nothing is wrong.
      const got = await lookMissed(gh, repo, `/hook/${s.id}/${hook.secret}`, cursor).catch(() => undefined);
      if (!live()) return undefined;
      if (!got) return void this.refetched.delete(s.id);
      this.refetched.add(s.id);
      // Full: the rest is still there at the next look.
      for (const e of got.events) if (!this.posted(s.id, e, false)) break;
      return undefined;
    };
    return startPolling({ trouble: () => undefined }, look, { everyMs: MISSED_EVERY_MS, firstMs: this.host.deps.warmupMs === 0 ? 0 : MISSED_FIRST_MS });
  }

  private start(s: Sentinel, token: object): () => void {
    const id = s.id;
    // A watcher stopped (or replaced) while a look was out says nothing more.
    const live = (): boolean => this.running.get(id)?.token === token;
    const ctx: TriggerContext<never> = {
      sentinel: s,
      cursor: () => this.host.cursor(id) as never,
      save: (c) => void (live() && this.host.saveCursor(id, c)),
      fire: (e) => void (live() && this.host.fire(id, e)),
      trouble: (w) => void (live() && this.host.trouble(id, w)),
    };
    const deps = this.host.deps;
    const t = s.trigger;
    try {
      switch (t.kind) {
        case 'beluga':
          return startBeluga(t, ctx, deps);
        case 'github':
          return startGitHub(t, ctx, deps);
        case 'stripe':
          return startStripe(t, ctx, deps);
        case 'uptime':
          return startUptime(t, ctx, deps);
        case 'sentry':
          return startSentry(t, ctx, deps);
        case 'plastic':
          return startPlastic(t, ctx, deps);
        case 'computer':
          return startComputer(t, ctx, deps);
        case 'linear':
          return startLinear(t, ctx, deps);
        case 'mail':
          return startMail(t, ctx, deps);
        case 'calendar':
          return startCalendar(t, ctx, deps);
        case 'webhook':
          this.webhooks.add(id);
          return this.hookStop(id, t.signature === 'github' ? this.startMissed(s, live) : undefined);
        default:
          return () => undefined;
      }
    } catch (err) {
      this.host.trouble(id, err instanceof Error ? err.message : String(err));
      return () => undefined;
    }
  }
}
