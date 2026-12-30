import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { writeJson } from '../../../net/mesh/files.js';
import { wallOf } from '../../sentinel/clock.js';
import { NOT_CONNECTED, SlackError } from '../web.js';

/**
 * A whale's reports on their way to its Slack channel (docs/slack.md, Reports), on your computer and on
 * the factory that covers for it. Each is written down before it goes, so closing Beluga or Slack being
 * down loses none; and one that may have arrived is looked for in the channel first, by the run's id in
 * the message's metadata, so none is there twice. One that was due while nobody could post it goes late,
 * with when it ran: at most the newest three of a whale, the others as one line, none older than a day.
 */

/** Older than this it is no news in a channel. */
export const REPORT_OLD_MS = 24 * 60 * 60_000;
/** Late reports of one whale that are posted; the ones before them are one line. */
export const LATE_MAX = 3;
/** Late ones wait for each other this long: more of them may be on their way here. */
const GATHER_MS = 5_000;
/** One this computer isn't the first to post for is left to that one for this long. */
const OTHERS_FIRST_MS = 2 * 60_000;
/** Posted later than this after its end, it says when it ran. */
const SAYS_WHEN_MS = 10 * 60_000;
const POSTED_KEPT = 500;

const Owed = z.object({
  run: z.string(),
  whale: z.string(),
  /** When it ran. */
  at: z.number(),
  /** Since when it is owed here. */
  since: z.number(),
  text: z.string(),
  /** It ran while your computers were off. */
  away: z.boolean().optional(),
  /** It ran on another computer: more of them may come, and another of yours may have posted it. */
  elsewhere: z.boolean().optional(),
  /** It may be there already: it was on its way, or another place tried. */
  maybe: z.boolean().optional(),
  /** The line that stands for this many earlier ones, the first of them from then. */
  stands: z.object({ n: z.number(), from: z.number() }).optional(),
});
type Owed = z.infer<typeof Owed>;
const BoxFile = z.object({ owed: z.array(z.unknown()).catch([]), posted: z.array(z.string()).catch([]) });

export interface OwedReport {
  readonly run: string;
  readonly whale: string;
  readonly at: number;
  readonly text: string;
  readonly away?: boolean;
  readonly elsewhere?: boolean;
  readonly maybe?: boolean;
}

export interface ReportBoxDeps {
  /** Null: memory only. */
  readonly file: string | null;
  readonly now: () => number;
  /** Post it → false: it goes to no channel any more. Throws what Slack said. */
  readonly post: (whale: string, text: string, run: string) => Promise<boolean>;
  /** Whether it is in its channel, posted after `since`; undefined: that can't be told. */
  readonly there: (whale: string, run: string, since: number) => Promise<boolean | undefined>;
  /** Slack won't have it: said to its owner. */
  readonly refused: (whale: string, err: unknown) => void;
  /** Nothing goes out now: another place may, or it isn't known yet what one did. */
  readonly holds?: () => boolean;
  /** Of your computers that are on, this one posts for the whale. */
  readonly mine?: (whale: string) => boolean;
  readonly tz?: (whale: string) => string | undefined;
  readonly log?: (line: string) => void;
}

/** Slack didn't take it, for a reason that passes: nothing arrived. */
const notNow = (e: unknown): boolean => e instanceof SlackError && (e.code === 'ratelimited' || e.code === NOT_CONNECTED);
/** No answer, or none that says: it may have arrived. */
const unknown = (e: unknown): boolean => !(e instanceof SlackError) || ['unreachable', 'bad_answer', 'internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'].includes(e.code);

export class ReportBox {
  private owed: readonly Owed[];
  private posted: readonly string[];
  private work: Promise<void> | undefined;
  private stopped = false;

  constructor(private readonly deps: ReportBoxDeps) {
    const read = BoxFile.safeParse(readFile(deps.file));
    this.owed = (read.success ? read.data.owed : []).flatMap((o) => ((r) => (r.success ? [r.data] : []))(Owed.safeParse(o)));
    this.posted = read.success ? read.data.posted : [];
  }

  /** A run's report is to go to its channel. Once for each run. */
  add(r: OwedReport): void {
    if (this.posted.includes(r.run) || this.owed.some((o) => o.run === r.run)) return;
    const now = this.deps.now();
    if (now - r.at > REPORT_OLD_MS) return;
    this.owed = [...this.owed, { ...r, since: now }];
    this.save();
  }

  /** The runs whose report is out, and those that may be. */
  sent(): { readonly posted: readonly string[]; readonly maybe: readonly string[] } {
    return { posted: this.posted, maybe: this.owed.filter((o) => o.maybe).map((o) => o.run) };
  }

  /** Another place posts the rest. */
  letGo(): void {
    this.owed = this.owed.filter((o) => o.maybe);
    this.save();
  }

  stop(): void {
    this.stopped = true;
  }

  /** Post what may go now. One look at a time. */
  look(): Promise<void> {
    this.work ??= this.each().finally(() => (this.work = undefined));
    return this.work;
  }

  private async each(): Promise<void> {
    this.gather();
    const tried = new Set<string>();
    for (;;) {
      const next = this.stopped || this.deps.holds?.() ? undefined : this.owed.filter((o) => !tried.has(o.run) && this.due(o)).sort((a, b) => a.at - b.at)[0];
      if (!next) return;
      tried.add(next.run);
      await this.one(next).catch((e: unknown) => this.deps.log?.(`report ${next.run}: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  private isLate = (o: Owed): boolean => o.away === true || this.deps.now() - o.at > SAYS_WHEN_MS;

  private due(o: Owed): boolean {
    const waited = this.deps.now() - o.since;
    if (o.elsewhere && waited < GATHER_MS) return false;
    return !o.elsewhere || waited >= OTHERS_FIRST_MS || (this.deps.mine?.(o.whale) ?? true);
  }

  /** Too old goes; of many late ones of a whale, one line stands for the first. */
  private gather(): void {
    const now = this.deps.now();
    let folded = false;
    let owed = this.owed.filter((o) => now - o.at <= REPORT_OLD_MS);
    for (const whale of new Set(owed.map((o) => o.whale))) {
      const late = owed.filter((o) => o.whale === whale && !o.maybe && this.isLate(o)).sort((a, b) => a.at - b.at);
      const own = late.filter((o) => !o.stands);
      const over = own.slice(0, Math.max(0, own.length - LATE_MAX));
      if (!over.length || late.some((o) => o.elsewhere && now - o.since < GATHER_MS)) continue;
      folded = true;
      const all = [...late.filter((o) => o.stands), ...over];
      const n = all.reduce((sum, o) => sum + (o.stands?.n ?? 1), 0);
      const from = Math.min(...all.map((o) => o.stands?.from ?? o.at));
      const last = over.at(-1)!;
      const line: Owed = { run: `more:${last.run}`, whale, at: last.at, since: last.since, text: '', ...(last.away ? { away: true } : {}), ...(last.elsewhere ? { elsewhere: true } : {}), stands: { n, from } };
      const gone = new Set(all.map((o) => o.run));
      owed = [...owed.filter((o) => !gone.has(o.run)), line];
      this.posted = [...this.posted, ...over.map((o) => o.run)].slice(-POSTED_KEPT);
    }
    if (!folded && owed.length === this.owed.length) return;
    this.owed = owed;
    this.save();
  }

  private async one(o: Owed): Promise<void> {
    // Before it goes a second time, or after another place may have posted it.
    if (o.maybe || o.elsewhere) {
      const there = await this.deps.there(o.whale, o.run, o.at);
      // It may be there, and nobody can say: once too few, never twice.
      if (there || (there === undefined && o.maybe)) return this.done(o);
    }
    if (this.stopped || this.deps.holds?.()) return;
    this.change(o, { ...o, maybe: true });
    try {
      await this.deps.post(o.whale, this.words(o), o.run);
      this.done(o);
    } catch (e) {
      if (notNow(e)) return this.change(o, { ...o, maybe: false });
      if (unknown(e)) throw e;
      this.done(o);
      this.deps.refused(o.whale, e);
    }
  }

  private words(o: Owed): string {
    const tz = this.deps.tz?.(o.whale);
    const clock = (at: number): string => clockOf(at, this.deps.now(), tz);
    if (o.stands) return o.stands.n === 1 ? `One earlier report, from ${clock(o.stands.from)}, is in Beluga.` : `${o.stands.n} earlier reports, from ${clock(o.stands.from)} to ${clock(o.at)}, are in Beluga.`;
    // Said by a whale about its owner's computer, as in its own chat.
    return !this.isLate(o) ? o.text : `_From ${clock(o.at)}${o.away ? ', while your computer was off' : ', sent late'}_\n\n${o.text}`;
  }

  private change(was: Owed, next: Owed): void {
    this.owed = this.owed.map((o) => (o.run === was.run ? next : o));
    this.save();
  }

  private done(o: Owed): void {
    this.owed = this.owed.filter((x) => x.run !== o.run);
    this.posted = [...this.posted, o.run].slice(-POSTED_KEPT);
    this.save();
  }

  private save(): void {
    if (this.deps.file) writeJson(this.deps.file, { owed: this.owed, posted: this.posted });
  }
}

/** "09:00", with the day when that isn't today. */
function clockOf(at: number, now: number, tz?: string): string {
  const [w, today] = [wallOf(at, tz), wallOf(now, tz)];
  const time = `${String(w.h).padStart(2, '0')}:${String(w.min).padStart(2, '0')}`;
  return w.d === today.d && w.m === today.m ? time : `${new Date(at).toLocaleDateString('en-GB', { weekday: 'long', ...(tz ? { timeZone: tz } : {}) })} ${time}`;
}

function readFile(file: string | null): unknown {
  if (!file) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return {};
  }
}
