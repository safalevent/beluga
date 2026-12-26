import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DomainState } from '../core/store.js';
import { NOT_HERE } from '../factory/access.js';
import { FactorySaidNo } from '../factory/member-link.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { FactoryChatRows } from '../shared/factory-chats.js';
import { LaterChange, type LaterView, laterWins } from '../shared/factory-later.js';

/**
 * Settle, Archive and Delete on a factory that can't be reached. Each is kept here
 * (~/.beluga/factory-later.json), so a restart keeps it, and goes when the factory is linked again,
 * in order. One change per chat waits: the last one that counts (laterWins).
 *
 * You chose from what you saw last, so before it goes the factory is asked what happened since:
 *  - An agent works in the chat, or it has news you haven't seen: nothing is done, and it shows again.
 *  - A delete that would lose work (uncommitted files, commits pushed nowhere, a thread's work), or
 *    that can't be checked: it's archived instead, as nobody could name that work to you.
 * A lost link keeps the change waiting; the factory's own no ends it, and you're told why.
 */

export const LATER_FILE = 'factory-later.json';
const MAX_PER_FACTORY = 200;
/** How long a change the factory took still shows, while the screens' own copies of its state catch up. */
const HOLD_MS = 5_000;
/** A factory that just started may not know its chats yet: "not here" counts at once only beside chats it does list. */
const GONE_MS = 2 * 60_000;
/** Archive and Delete work on folders there. */
const LONG_MS = 120_000;
/** The most rows one list of chats has. */
const MAX_ROWS = 200;

const Entry = z.object({
  key: z.string().uuid(),
  factory: z.string().regex(/^[0-9a-f]{16}$/),
  id: z.string().min(1).max(200),
  name: z.string().max(200),
  worktree: z.boolean(),
  change: LaterChange,
  /** The newest thing you could have seen in it, by the factory's clock (none known: when you did this). */
  seen: z.number(),
});
type Entry = z.infer<typeof Entry>;
const File = z.object({ v: z.literal(1), items: z.array(z.unknown()) });

export interface LaterAsk {
  readonly id: string;
  readonly change: LaterChange;
  readonly name: string;
  readonly worktree: boolean;
  readonly seen: number;
}

/** What the factory is asked through: its full id, one call on its link, and whether it lists any chat now. */
export interface LaterPort {
  readonly fid: string;
  readonly name: string;
  readonly call: (method: string, args: readonly unknown[], timeoutMs?: number) => Promise<unknown>;
  readonly listsChats: () => boolean;
}

export interface LaterNews {
  readonly title: string;
  readonly body: string;
}

/** The newest thing in a chat that this computer's copy of the factory's state has. */
export function seenIn(state: Pick<DomainState, 'log' | 'triage' | 'projects'> | undefined, id: string): number | undefined {
  const channel = `ws:${id}`;
  const at = Math.max(0, state?.triage?.[channel]?.lastAt ?? 0, ...(state?.log ?? []).flatMap((l) => (l.channel === channel ? [l.ts] : [])));
  if (at) return at;
  return (state?.projects ?? []).flatMap((p) => p.workspaces).find((w) => w.id === id)?.createdAt || undefined;
}

type Now = { readonly is: 'gone' | 'archived' | 'news' | 'quiet' | 'unknown' };
type Outcome = { readonly how: 'done' | 'gone' } | { readonly how: 'told'; readonly news: LaterNews };

const saidNo = (err: unknown): err is FactorySaidNo => err instanceof FactorySaidNo;
const done: Outcome = { how: 'done' };

/** The chat as it is there now, against what you saw last. */
async function lookNow(port: LaterPort, e: Entry): Promise<Now> {
  const channel = `ws:${e.id}`;
  let rows: FactoryChatRows['chats'];
  try {
    // Reading it loads its history there, so the list knows when it was last active.
    await port.call('factory.chats.read', [port.fid, channel, { limit: 1 }]);
    rows = FactoryChatRows.parse(await port.call('factory.chats.list', [port.fid, { limit: MAX_ROWS }])).chats;
  } catch (err) {
    if (saidNo(err)) return { is: err.message === NOT_HERE ? 'gone' : 'unknown' };
    if (err instanceof z.ZodError) return { is: 'unknown' };
    throw err;
  }
  const row = rows.find((r) => r.channel === channel);
  // The list has the most recent first: one past its end has no news.
  if (!row) return { is: rows.length >= MAX_ROWS ? 'quiet' : 'unknown' };
  if (row.state === 'archived') return { is: 'archived' };
  const at = Date.parse(row.lastActivity);
  if (row.state === 'working' || at > e.seen) return { is: 'news' };
  return { is: Number.isNaN(at) ? 'unknown' : 'quiet' };
}

const VERB: Readonly<Record<LaterChange, string>> = { settle: 'settle', unsettle: 'un-settle', archive: 'archive', delete: 'delete' };
const back = (port: LaterPort, e: Entry, why: string): Outcome => ({ how: 'told', news: { title: `Didn’t ${VERB[e.change]} “${e.name}” on ${port.name}`, body: why } });

/** Whether deleting it loses nothing of its own. Not known counts as losing. */
async function losesNothing(port: LaterPort, e: Entry): Promise<boolean> {
  if (!e.worktree) return true;
  try {
    const loss = (await port.call('workspaces.deleteLoss', [e.id], LONG_MS)) as { readonly files?: unknown; readonly unpushed?: unknown } | undefined;
    return loss?.files === 0 && loss.unpushed === 0;
  } catch (err) {
    if (saidNo(err)) return false;
    throw err;
  }
}

/** Do one there. Throws when the link went: it waits on. */
async function send(port: LaterPort, e: Entry): Promise<Outcome> {
  try {
    if (e.change === 'unsettle') {
      await port.call('triage.unsettle', [`ws:${e.id}`]);
      return done;
    }
    const now = await lookNow(port, e);
    if (now.is === 'gone') return { how: 'gone' };
    if (now.is === 'archived' && e.change !== 'delete') return done;
    if (now.is === 'news') return back(port, e, 'Something new happened in it while the factory was away. Look at it first.');
    if (e.change === 'settle') {
      await port.call('triage.settle', [`ws:${e.id}`]);
      return done;
    }
    if (e.change === 'delete' && now.is !== 'unknown' && (await losesNothing(port, e))) {
      // No thread was named (`told`): work in one stops the delete there, and nothing goes.
      if ((await port.call('workspaces.remove', [e.id, { quiet: true }], LONG_MS)) === true) return done;
    }
    const put = now.is === 'archived' || (await port.call('workspaces.archive', [e.id, false, { quiet: true }], LONG_MS)) === true;
    if (!put) return back(port, e, 'The factory could not do it. Try again from its row.');
    if (e.change === 'archive') return done;
    return { how: 'told', news: { title: `Archived “${e.name}” instead of deleting it`, body: `It may have work on ${port.name} that is nowhere else. Delete it from the archive there if you don’t need it.` } };
  } catch (err) {
    if (!saidNo(err)) throw err;
    return err.message === NOT_HERE ? { how: 'gone' } : back(port, e, err.message);
  }
}

export interface FactoryLaterOptions {
  /** What waits changed: the screens draw it again. */
  readonly changed: () => void;
  readonly tell: (news: LaterNews) => void;
  readonly now?: () => number;
  readonly holdMs?: number;
  readonly log?: (line: string) => void;
}

export class FactoryLater {
  private items: readonly Entry[];
  /** Taken by the factory, and still shown for a moment. */
  private held: readonly Entry[] = [];
  private readonly flushing = new Set<string>();
  private readonly goneSince = new Map<string, number>();
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(
    private readonly file: string,
    private readonly opts: FactoryLaterOptions,
  ) {
    const parsed = File.safeParse(readJson(file));
    this.items = parsed.success ? parsed.data.items.flatMap((i) => Entry.safeParse(i).data ?? []) : [];
  }

  /** Keep a change for `factory`. Throws when it can't be saved, so nothing shows as done that a restart would lose. */
  add(factory: string, ask: LaterAsk): void {
    const was = this.items.find((e) => e.factory === factory && e.id === ask.id);
    const change = laterWins(was?.change, ask.change);
    if (was?.change === change) return;
    const rest = this.items.filter((e) => e !== was);
    if (rest.filter((e) => e.factory === factory).length >= MAX_PER_FACTORY) throw new Error(`${MAX_PER_FACTORY} changes already wait for this factory. Do more when it’s back.`);
    this.held = this.held.filter((e) => !(e.factory === factory && e.id === ask.id));
    this.save([...rest, { key: randomUUID(), factory, id: ask.id, name: ask.name.slice(0, 200), worktree: ask.worktree, change, seen: ask.seen }]);
  }

  /** Undo one that still waits. → whether it did. */
  cancel(factory: string, id: string): boolean {
    const rest = this.items.filter((e) => !(e.factory === factory && e.id === id));
    if (rest.length === this.items.length) return false;
    this.save(rest);
    return true;
  }

  /** You left the factory: nothing waits for it. */
  drop(factory: string): void {
    this.held = this.held.filter((e) => e.factory !== factory);
    if (this.waits(factory)) this.save(this.items.filter((e) => e.factory !== factory));
  }

  waits(factory: string): boolean {
    return this.items.some((e) => e.factory === factory);
  }

  /** What the screens show for a factory. */
  list(factory: string): LaterView[] {
    const view = (e: Entry): LaterView => ({ id: e.id, name: e.name, change: e.change });
    return [...this.held.filter((e) => e.factory === factory).map((e) => ({ ...view(e), sent: true as const })), ...this.items.filter((e) => e.factory === factory).map(view)];
  }

  /** The factory is linked: send what waits, one at a time, in order. */
  async flush(factory: string, port: LaterPort): Promise<void> {
    if (this.flushing.has(factory) || !this.waits(factory)) return;
    this.flushing.add(factory);
    const tried = new Set<string>();
    try {
      for (;;) {
        const e = this.items.find((x) => x.factory === factory && !tried.has(x.key));
        if (!e) return;
        tried.add(e.key);
        const outcome = await send(port, e);
        if (outcome.how === 'gone' && !this.reallyGone(e, port)) continue;
        this.goneSince.delete(e.key);
        // Undone, or changed again, while it went: that one counts.
        if (!this.items.some((x) => x.key === e.key)) continue;
        if (outcome.how === 'told') this.opts.tell(outcome.news);
        else this.hold(e);
        this.save(this.items.filter((x) => x.key !== e.key));
      }
    } catch (err) {
      this.opts.log?.(`factory-later: ${port.name} went away, the rest waits: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.flushing.delete(factory);
    }
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private reallyGone(e: Entry, port: LaterPort): boolean {
    if (port.listsChats()) return true;
    const now = (this.opts.now ?? Date.now)();
    const since = this.goneSince.get(e.key) ?? now;
    this.goneSince.set(e.key, since);
    return now - since >= GONE_MS;
  }

  private hold(e: Entry): void {
    this.held = [...this.held, e];
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.held.includes(e)) return;
      this.held = this.held.filter((x) => x !== e);
      this.opts.changed();
    }, this.opts.holdMs ?? HOLD_MS);
    timer.unref();
    this.timers.add(timer);
  }

  private save(next: readonly Entry[]): void {
    writeJson(this.file, { v: 1, items: next });
    this.items = next;
    this.opts.changed();
  }
}
