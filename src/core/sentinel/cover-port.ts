import type { BotVoice } from './bot-voice.js';
import type { SentinelChats } from './chat.js';
import type { CoverSaid } from './cover-model.js';
import type { CoverView } from './cover.js';
import type { RunFolders } from './files.js';
import type { MetricFiles } from './metric-files.js';
import type { WhaleFiles } from './whale-files.js';
import type { MetricSeries, ModelChoice, RunBy, RunSummary, RunTrigger, Sentinel } from './model.js';

/**
 * What a factory that covers for a computer (cover.ts) reaches inside Sentinels, on both sides: the
 * computer it goes from (factory/cover-home.ts) and the standby copies on the factory
 * (factory/cover-here.ts). The copies live in a Sentinels of their own there, beside the factory's.
 */
export interface CoverPort {
  readonly items: () => readonly Sentinel[];
  /** A sentinel's runs, oldest first. */
  readonly runsOf: (id: string) => readonly RunSummary[];
  readonly hasRun: (id: string) => boolean;
  readonly cursor: (id: string) => unknown;
  readonly folders: RunFolders;
  readonly metricFiles: MetricFiles;
  /** Each whale's own folder. */
  readonly files: WhaleFiles;
  readonly voice: BotVoice;
  /** Its mind and its open question (it thinks by itself, mind.ts). */
  readonly chats: Pick<SentinelChats, 'mindOf' | 'setMind' | 'askOf' | 'setAsk'>;
  /** What you picked in its own chat for the steps that name no model. */
  readonly pick: (id: string) => ModelChoice | undefined;
  /** The variables it sees here (names and values; only names leave). */
  readonly env: (projectId: string | undefined, id: string) => Readonly<Record<string, string>>;
  /** The names of the variables it holds itself. */
  readonly ownVars: (id: string) => readonly string[];
  /** Its numbers as the screens have them: the last points, never the files. */
  readonly metrics: (id: string) => readonly MetricSeries[];
  /** Its runs since its day began here, for its runs per day. */
  readonly ranToday: (id: string) => { readonly since: number; readonly n: number };
  /** The sentinels, their runs and what was said are on disk now. → whether they are. */
  readonly flush: () => boolean;
  /** Added, or put over the one here; `cursor`: what its event trigger saw last. */
  readonly put: (item: Sentinel, cursor?: { readonly value: unknown }) => void;
  readonly drop: (id: string) => void;
  /** Runs that ended somewhere else, put among the ones here by their time. */
  readonly adopt: (runs: readonly RunSummary[]) => void;
  /** A run goes for good, its files and conversations with it. */
  readonly letGo: (runId: string) => void;
  /** A sentinel's numbers have new lines in their files. */
  readonly numbersCame: (id: string) => void;
  readonly start: (id: string, by: RunBy, trigger: RunTrigger) => void;
  /** The sentinels that run after this one's run, of those `only` lets through. */
  readonly follow: (s: Sentinel, run: RunSummary, only: (id: string) => boolean) => void;
  /** What `held` answers changed. */
  readonly heldChanged: () => void;
  /** Old runs go, as after a run here. */
  readonly tidy: () => void;
  readonly show: (view: CoverView | undefined) => void;
}

/** What sharing a whale with a friend reaches, on both sides (core/friend-share/whales.ts). */
export interface WhalePort extends CoverPort {
  /** A run that ended on the other person's computer is in the history here: its report in this chat, and what follows from it. */
  readonly ended: (s: Sentinel, run: RunSummary) => void;
  /** What goes on of it here stops: a run, one that waits, a thought. */
  readonly stopRuns: (id: string) => void;
  /** A run of it goes here, or waits to. */
  readonly going: (id: string) => boolean;
}

/** Something a standby copy didn't do. `tried`: it ran and lacked something there. */
export interface LeftThere {
  readonly by: RunBy;
  readonly trigger: RunTrigger;
  readonly at: number;
  readonly why: string;
  readonly tried?: true;
}

/** What the standby copies' Sentinels asks of the factory's side. */
export interface CoverEngine {
  /** It is the computer's to do. */
  readonly left: (s: Sentinel, what: LeftThere) => void;
  /** Its owner isn't here to hear it: kept for its chat on their computer, with the run that said it (none: a thought did). */
  readonly said: (s: Sentinel, runId: string | undefined, said: CoverSaid) => void;
  /** What its steps with no model of their own run with, as on its computer. */
  readonly pick: (id: string) => ModelChoice | undefined;
  /** The time zone of the computer it is from: its schedule and its days are in that one. */
  readonly tz: (id: string) => string | undefined;
  /** How many runs its computer had in the day that began then. */
  readonly ranSince: (id: string, since: number) => number;
  /** How much of its owner's own five-hour window is used, in percent (none: unknown). */
  readonly planUsed: (s: Sentinel) => number | undefined;
}
