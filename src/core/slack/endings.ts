import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { SlackEndKind } from './offers.js';

/**
 * The summary a Slack thread gets when its chat ends (docs/slack.md). One flow for every way to merge,
 * archive or delete: the person is asked first (in the dialog, or with a card in the chat that ordered
 * it), and on a yes the chat leaves the screen while Beluga reads it, writes the summary and posts it.
 * Only then is it archived or deleted. Each step is on disk before it is done, so a restart goes on
 * from there, and nothing is posted twice.
 */

const Leaving = z.object({ id: z.string(), how: z.enum(['archive', 'delete']), told: z.array(z.string()).default([]) });
/** What takes a chat away once its summary is posted: done again after a restart. */
export type Leaving = z.infer<typeof Leaving>;

const Job = z.object({
  id: z.string(),
  /** `ws:<id>`. */
  chat: z.string(),
  where: z.object({ channel: z.string(), thread: z.string() }),
  /** How the work ended, in a line: what is posted when no summary could be written. */
  lead: z.string(),
  /** The chat's work, as the model reads it. */
  content: z.string(),
  /** The message, once written. */
  text: z.string().optional(),
  /** When it was first handed to Slack: from then on the thread is looked at before it is sent again. */
  sentAt: z.number().optional(),
  posted: z.boolean().optional(),
  /** Given up after it was handed to Slack: kept so that a new try finds a message that did arrive. */
  failed: z.boolean().optional(),
  leaving: Leaving.optional(),
});
export type EndingJob = z.infer<typeof Job>;

export interface EndingDeps {
  /** Where the summaries under way are kept (null: only in memory). */
  readonly file: string | null;
  /** Whether a chat's summary may still be offered: it has a thread that hears it, and nobody answered yet. */
  readonly offered: (chat: string) => boolean;
  /** Whether a summary was agreed to, and not begun yet. */
  readonly agreed: (chat: string) => boolean;
  /** Keep the answer: `send` agreed, `done` answered for good, undefined: it may be offered again. */
  readonly settle: (chat: string, answer: 'send' | 'done' | undefined) => void;
  readonly threadOf: (chat: string) => { readonly channel: string; readonly thread: string } | undefined;
  /** Read the chat's work, from its log or from disk. */
  readonly read: (chat: string) => string;
  /** The message for a job: the model's summary, or its lead. */
  readonly write: (job: EndingJob) => Promise<string>;
  /** Post it, marked with the job's id; throws when Slack didn't take it. */
  readonly post: (job: EndingJob & { readonly text: string }) => Promise<void>;
  /** Whether the thread has the job's message already; throws when Slack can't say. */
  readonly inThread: (job: EndingJob & { readonly sentAt: number }) => Promise<boolean>;
  /** A card in `channel` → whether the person said Send. */
  readonly ask: (chat: string, what: SlackEndKind, channel: string, signal: AbortSignal) => Promise<boolean>;
  /** It could not be posted: said where the person sees it. */
  readonly failed: (job: EndingJob, why: string) => void;
  /** Waits before each new try. */
  readonly retryMs?: readonly number[];
  readonly now?: () => number;
}

const RETRY_MS = [3_000, 15_000] as const;

export class SlackEndings {
  private jobs: readonly EndingJob[];
  /** Cards waiting now, by chat: a second order for the same chat waits for the same card. */
  private readonly asking = new Map<string, { readonly answer: Promise<void>; readonly stop: AbortController }>();
  private readonly running = new Map<string, Promise<boolean>>();
  /** Chats answered for an action that hasn't happened yet: when it doesn't, the answer goes (notDone). */
  private readonly fresh = new Set<string>();

  constructor(private readonly deps: EndingDeps) {
    this.jobs = load(deps.file);
  }

  /** The person answered in a dialog. A card that waits for the same chat closes. */
  answer(chats: readonly string[], send: boolean): void {
    for (const chat of chats) {
      this.keep(chat, send);
      this.asking.get(chat)?.stop.abort();
    }
  }

  /** Ask in `channel` about each of `chats` nobody answered for yet. Undefined: nothing to ask. */
  ask(chats: readonly string[], what: SlackEndKind, channel: string): Promise<void> | undefined {
    const open = chats.filter((c) => this.deps.offered(c));
    if (!open.length) return undefined;
    return Promise.all(open.map((c) => this.askOne(c, what, channel))).then(() => undefined);
  }

  private askOne(chat: string, what: SlackEndKind, channel: string): Promise<void> {
    const waiting = this.asking.get(chat);
    if (waiting) return waiting.answer;
    const stop = new AbortController();
    const answer = this.deps
      .ask(chat, what, channel, stop.signal)
      .then(
        // Answered in a dialog meanwhile: that answer stands. No answer in time is a no: the action never waits for good.
        (send) => this.keep(chat, send),
        () => this.keep(chat, false),
      )
      .finally(() => this.asking.delete(chat));
    this.asking.set(chat, { answer, stop });
    return answer;
  }

  private keep(chat: string, send: boolean): void {
    if (!this.deps.offered(chat)) return;
    this.fresh.add(chat);
    this.deps.settle(chat, send ? 'send' : 'done');
  }

  /** The action the chats were answered for didn't happen (a conflict, a refusal, a stopped run): the next one asks again. */
  notDone(chats: readonly string[]): void {
    for (const chat of chats) if (this.fresh.delete(chat)) this.deps.settle(chat, undefined);
  }

  /** Something merged: its summary goes out now, when one was agreed to. */
  merged(chat: string, lead: string): void {
    this.fresh.delete(chat);
    if (this.deps.agreed(chat)) void this.begin(chat, lead)?.then((ok) => ok && this.finish(chat));
  }

  /** Whether one of `chats` has a summary agreed to, or under way. */
  waiting(chats: readonly string[]): boolean {
    return chats.some((c) => this.deps.agreed(c) || this.jobs.some((j) => j.chat === c && !j.failed));
  }

  /**
   * Before the chats in `chats` go: post the summaries agreed to. Undefined: there are none. → whether
   * the chats may go. When a post failed they stay, so that nothing is lost and the person can choose again.
   */
  beforeLeaving(chats: readonly string[], leaving: Leaving): Promise<boolean> | undefined {
    const mine = chats.filter((c) => this.waiting([c]));
    if (!mine.length) return undefined;
    const lead = leaving.how === 'archive' ? 'The chat was archived.' : 'The chat was deleted.';
    return Promise.all(mine.map((c) => this.begin(c, lead, leaving) ?? Promise.resolve(true))).then((all) => all.every(Boolean));
  }

  /** The archive or delete of `chats` ended: they `went`, or they stay. Nothing of it is done again after a restart. */
  left(chats: readonly string[], went: boolean): void {
    if (went) for (const chat of chats) this.fresh.delete(chat);
    else this.notDone(chats);
    for (const j of this.jobs.filter((x) => chats.includes(x.chat) && !this.running.has(x.chat))) {
      if (j.posted || went) this.drop(j.chat);
      // Refused before its summary began (work that would be lost turned up since): it may be offered again.
      else if (!j.failed) this.release(j.chat);
    }
  }

  /**
   * After a restart: what was under way goes on. A chat that was leaving is taken away again (`leave`
   * comes back through beforeLeaving, which finds its job); one that is gone already only gets its post.
   */
  resume(leave: (leaving: Leaving) => Promise<unknown> | undefined): void {
    const again = new Map(this.jobs.flatMap((j) => (j.leaving ? [[j.leaving.id, j.leaving] as const] : [])));
    const back = new Set([...again.values()].filter((l) => leave(l) !== undefined).map((l) => l.id));
    for (const j of this.jobs) if (!j.failed && (!j.leaving || !back.has(j.leaving.id))) void this.run(j.chat).then((ok) => ok && this.drop(j.chat));
  }

  /** The summary of one chat, begun or joined. */
  private begin(chat: string, lead: string, leaving?: Leaving): Promise<boolean> | undefined {
    this.fresh.delete(chat);
    const had = this.jobs.find((j) => j.chat === chat);
    if (had) {
      if (this.deps.agreed(chat)) this.deps.settle(chat, 'done');
      // A new try after it gave up: written again, under the same mark.
      if (had.failed) this.patch(chat, { failed: undefined, text: undefined, lead, content: this.deps.read(chat) });
      if (leaving) this.patch(chat, { leaving });
      return this.run(chat);
    }
    const where = this.deps.threadOf(chat);
    if (!where) return undefined;
    this.save([...this.jobs, { id: randomUUID(), chat, where, lead, content: this.deps.read(chat), ...(leaving ? { leaving } : {}) }]);
    // Kept by the job from here on.
    this.deps.settle(chat, 'done');
    return this.run(chat);
  }

  private run(chat: string): Promise<boolean> {
    const going = this.running.get(chat);
    if (going) return going;
    const job = this.send(chat)
      .catch((err: unknown) => this.gaveUp(chat, err))
      .finally(() => this.running.delete(chat));
    this.running.set(chat, job);
    return job;
  }

  private async send(chat: string): Promise<boolean> {
    const at = (): EndingJob => this.jobs.find((j) => j.chat === chat)!;
    if (at().posted) return true;
    if (at().text === undefined) this.patch(chat, { text: await this.deps.write(at()) });
    const waits = this.deps.retryMs ?? RETRY_MS;
    for (let i = 0; ; i++) {
      try {
        const { sentAt } = at();
        // Handed over before (a restart, a lost answer): only sent again when the thread doesn't have it.
        if (sentAt === undefined || !(await this.deps.inThread({ ...at(), sentAt }))) {
          if (sentAt === undefined) this.patch(chat, { sentAt: (this.deps.now ?? Date.now)() });
          await this.deps.post({ ...at(), text: at().text! });
        }
        this.patch(chat, { posted: true });
        return true;
      } catch (err) {
        const wait = waits[i];
        if (wait === undefined) throw err;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  private gaveUp(chat: string, err: unknown): false {
    const job = this.jobs.find((j) => j.chat === chat);
    this.release(chat);
    if (job) this.deps.failed(job, err instanceof Error ? err.message : String(err));
    return false;
  }

  /** Its summary won't go out now, and may be offered again. One Slack may have taken keeps its mark. */
  private release(chat: string): void {
    if (this.jobs.find((j) => j.chat === chat)?.sentAt === undefined) this.drop(chat);
    else this.patch(chat, { failed: true, leaving: undefined });
    this.deps.settle(chat, undefined);
  }

  /** A posted summary with nothing left to do after it. One whose chat is leaving is kept until it left. */
  private finish(chat: string): void {
    if (!this.jobs.find((j) => j.chat === chat)?.leaving) this.drop(chat);
  }

  private drop(chat: string): void {
    this.save(this.jobs.filter((j) => j.chat !== chat));
  }

  private patch(chat: string, change: Partial<EndingJob>): void {
    this.save(this.jobs.map((j) => (j.chat === chat ? { ...j, ...change } : j)));
  }

  private save(jobs: readonly EndingJob[]): void {
    this.jobs = jobs;
    const { file } = this.deps;
    if (!file) return;
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(jobs), { mode: 0o600 });
    renameSync(tmp, file);
  }
}

function load(file: string | null): readonly EndingJob[] {
  if (!file) return [];
  try {
    const saved = z.array(Job).safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (saved.success) return saved.data;
    console.warn('[slack] the summaries under way could not be read:', saved.error.message);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[slack] the summaries under way could not be read:', err);
  }
  return [];
}
