import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { posixSh } from '../../terminal/pty.js';
import { killTree, ownGroup } from '../process-tree.js';
import { inertText } from './inert.js';
import { cleanWords } from './mask.js';
import type { DashboardTools, SentinelTools } from '../../agent/types.js';
import { mentionsSecret } from '../../agent/policy.js';
import { baseEnv } from '../peer-run.js';
import type { NoticeEvent } from '../notify.js';
import { type Named, mentionNote, personMentions } from '../person-mentions.js';
import type { RunFolders } from './files.js';
import type { WhaleFiles } from './whale-files.js';
import type { AgentRef } from '../../protocol.js';
import type { Effort } from '../../shared/settings-schema.js';
import {
  type ClaudeStep,
  type FriendStep,
  type HttpStep,
  type MeasureStep,
  type MergeStep,
  type ChatStep,
  type MessageStep,
  type ModelChoice,
  type NotifyStep,
  type PrStep,
  type Run,
  type ScriptStep,
  type Sentinel,
  type Step,
  type StepProject,
  type StepRun,
  type RunWork,
  type TriedModel,
  type TriggerStep,
  APPROVAL_MS,
  SCRIPT_LANGUAGE_INFO,
  STEP_INFO,
  accessAllows,
  accessNeeded,
  ACCESS_INFO,
  capPayload,
  firstLine,
  stepAvailable,
  stepAgent,
  stepEffort,
} from './model.js';
import type { Row, Source } from '../../shared/view-spec.js';
import { withWork } from './minds.js';
import { type ReadyModel, choicesOf, modelWentAway, noModelWords, takeOverNote, withPick } from './fallback.js';
import { type Measured, keptWords, measureFrom, readOutput } from './metrics.js';
import { asSentinel } from './acting.js';
import { lookedAt } from './looked.js';
import { headOf, tailOf } from '../text-cut.js';
import { type RunBriefInput, sentinelRunPrompt, stepMaterial } from './prompt.js';
import { wallOf } from './clock.js';
import { type RenderContext, dateText, jsonInside, render } from './render.js';
import { ASSISTANT_TITLE, COMPUTER_WORD, THE_COMPUTER } from '../../shared/assistant.js';

/**
 * A run's steps, one after the other (docs/sentinel.md §4, "Runner"): Ask Claude, Run a script,
 * Notify me, Call a service, Open a pull request, Merge if acceptable (§5), Message a chat, Ask a
 * friend's Claude, Run another sentinel. A step's output is text; the run stops when a script exits
 * non-zero, a service answers an error, Claude calls sentinel_stop (skipped: nothing to do), the
 * time limit is reached, or you stop it. Steps of later phases are refused with a clear line.
 * Everything it needs is injected, so the tests fake it.
 */

export interface ShellResult {
  readonly exitCode?: number;
  readonly output: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
  readonly ms: number;
}

export type SentinelShell = (command: string, cwd: string, timeoutMs: number, env: Record<string, string>, signal: AbortSignal, opts?: { /** Nothing of this computer's environment but the basics (PATH, HOME, language, temp): a friend's whale. */ readonly bare?: boolean }) => Promise<ShellResult>;

/** A friend's whale's agent step here: worked on as that friend's request is, with their trust (core/gateway/serve.ts), never as you. */
export type FriendsAgent = (input: { readonly sentinel: Sentinel; readonly prompt: string; readonly projectId?: string; readonly workspaceId?: string; readonly signal: AbortSignal; readonly tools: { readonly sentinel: SentinelTools; readonly dashboard: DashboardTools } }) => Promise<string>;

export interface SentinelClaude {
  /** Ask your Claude in a conversation → the request's id (undefined: it can't be asked there). `shown`: what the chat shows you asked. */
  /** `step`: the sentinel whose step it is (none: a person's words about one). */
  ask(prompt: string, channel: string, shown: string, step?: Sentinel): string | undefined;
  /** The same under this request's id, with nothing shown as said by you: a sentinel (`itself`) starts it. */
  quietly?(prompt: string, channel: string, requestId: string, itself: Sentinel): string | undefined;
  /** That request's final message; rejects with what went wrong (an error, a denial). */
  wait(requestId: string): Promise<string>;
  /** What that request's agent did so far, a line a step (none: not known). */
  steps?(requestId: string): readonly string[];
  /** Stop it (the run's time limit, or you stopped the run). */
  cancel(requestId: string, note: string): void;
}

export interface SentinelPlace {
  readonly channel: string;
  readonly workspaceId?: string;
}

export interface SentinelPlaces {
  /** A new quiet chat in the project's main folder (ask-only). */
  projectChat(projectId: string, title: string): Promise<SentinelPlace | undefined>;
  /** A new quiet worktree. */
  worktree(projectId: string, name: string): Promise<SentinelPlace | undefined>;
  /**
   * A new chat in Your Mac. `run`: a run's own (BLG-566): it doesn't take your open tab nor count
   * toward Open chats, and runs on the agent its step chose (else your default).
   */
  macChat(run?: { readonly agent?: AgentRef | undefined }): SentinelPlace | undefined;
  /**
   * Put a run's chat away, as its sentinel keeps them (BLG-566): a project chat is archived (it can be
   * restored), a Your Mac one deleted (its report and outputs stay with the run). Never a worktree.
   * → whether it is away now: not while you have it open, or while a thread of it works or needs you.
   */
  putAway?(channel: string): Promise<boolean>;
  /**
   * Delete a run's chat for good, as you asked (BLG-577): a project chat and its conversation, a Your
   * Mac chat; its agent stops first. Never a worktree. A chat with threads is archived with them
   * instead: their branches and worktrees are work, and the run's dialog does not name it.
   */
  deleteChat?(channel: string): Promise<'deleted' | 'archived'>;
  /** Whether a run's project chat has threads, archived ones too: then deleting the run deletes nothing. */
  hasThreads?(channel: string): boolean;
  /** Whether a worktree has commits or changes of its own (undefined: can't tell, so it stays). */
  madeChanges(workspaceId: string): Promise<boolean | undefined>;
  /** On a factory: a chat outside any project, for a step on the computer itself (there is no Your Mac there). */
  homeChat?(title: string): Promise<SentinelPlace | undefined>;
  /** Archive a worktree quietly (nothing of yours is lost). */
  archive(workspaceId: string): Promise<unknown>;
  /**
   * The agent a run's own chat or worktree runs for the next step (BLG-497); undefined: your default.
   * `effort`: the step's thinking effort (undefined: Settings' effort).
   */
  setAgent?(workspaceId: string, agent: AgentRef | undefined, effort?: Effort | null): void;
}

/** A pull request as GitHub sees it now (for the merge gate, §5). */
export interface PrLook {
  readonly number: number;
  readonly url: string;
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
  readonly draft: boolean;
  readonly conflicts: boolean;
  readonly checks: 'passing' | 'pending' | 'failing' | 'none';
  /** The checks that failed, by name. */
  readonly failed: readonly string[];
  /** How many checks it has. */
  readonly count: number;
  /** Its head commit (GitHub's headRefOid). */
  readonly head?: string;
}

/** Where a run's pull request lives: its worktree, else the project's main folder. */
export interface PrPlace {
  readonly workspaceId?: string;
  readonly projectId?: string;
}

export interface PrRef {
  readonly number: number;
  readonly url: string;
  /** What the run's words call it when it isn't "#52" ("review 22"). */
  readonly label?: string;
  /** Where it lives when it isn't GitHub ("Plastic"): its words name it, and it has no checks. */
  readonly on?: string;
}

/** A pull request (or a Plastic review) in a run's words. */
export const prName = (pr: PrRef): string => pr.label ?? `#${pr.number}`;

/** GitHub for the pull request and merge steps (the workbench and gh; fakes in the tests). Each answers why not in words. */
export interface SentinelGitHub {
  /** Push the worktree and open a pull request (the project's PR instructions, or its commits). */
  openPr(workspaceId: string, opts: { readonly draft: boolean }): Promise<PrRef | string>;
  look(where: PrPlace, number: number): Promise<PrLook | string>;
  /**
   * A one-shot reviewer (read-only, a small model, two minutes): ship or hold, in one sentence, and
   * the commit it diffed (the worktree's HEAD). Undefined: it couldn't.
   */
  review(where: PrPlace, pr: PrRef): Promise<{ readonly verdict: 'ship' | 'hold'; readonly line: string; readonly head?: string } | undefined>;
  /** Merge it only if its head is still `head` (gh pr merge --match-head-commit). */
  merge(where: PrPlace, pr: PrRef, method: MergeStep['method'], head: string): Promise<true | string>;
}

/** The Beluga network's chats, as you (Message a chat). */
export interface SentinelChat {
  /** Write in `dm:<peerId>` or `group:<id>`; throws in words. */
  post(to: string, text: string): void;
  /** The chat's name ("Ata", "Launch crew"). */
  nameOf(to: string): string | undefined;
  readonly friends: () => readonly Named[];
  /** Whether a friend is in that chat (and sees the message there). */
  shares(to: string, peerId: string): boolean;
  /** A direct message saying where you mentioned them. */
  tell(peerId: string, note: string): void;
  readonly me: () => string;
}

/** Your own chats, woken by a Wake one of your chats step (BLG-397). */
export interface SentinelWake {
  /** Why a sentinel may not wake this chat (it is not yours alone), in words; undefined when it may. */
  readonly refusal: (to: string) => string | undefined;
  /** Send the prompt into the chat → its message id. A run's step delivers once. Throws in words. */
  deliver(input: { readonly sentinel: { readonly id: string; readonly name: string }; readonly run: string; readonly step: string; readonly to: string; readonly text: string }): Promise<string>;
  /** Until the turn it started ends, `ms` pass, or `signal` aborts: its state, and its answer once it ended. */
  wait(messageId: string, ms: number, signal: AbortSignal): Promise<ChatOutcome>;
}

export interface ChatOutcome {
  readonly state: 'queued' | 'working' | 'answered' | 'failed' | 'lost';
  readonly answer?: string;
}

/** A friend's Claude through the gateway, as you (their trust applies). */
export interface FriendAnswer {
  readonly state: string;
  readonly final: boolean;
  readonly summary?: string;
  readonly data?: unknown;
  /** Whose Claude answered. */
  readonly name?: string;
}

export interface SentinelFriends {
  /** → the request's id; throws in words (not a friend, their Mac can't take it). */
  ask(input: { readonly person: string; readonly ask: string; readonly summary: string; readonly project?: string }): string;
  /** Until it ends or `ms` pass: its state, and its answer once done. */
  wait(id: string, ms: number): Promise<FriendAnswer>;
  cancel(id: string): void;
}

/** Your answer to a merge waiting for you, and how it went (the API call that sent it waits for this). */
export interface YourAnswer {
  readonly choice: 'merge' | 'skip' | 'expired';
  readonly settle?: (why?: string) => void;
}

export interface RunnerDeps {
  readonly now: () => number;
  readonly claude?: SentinelClaude;
  readonly places?: SentinelPlaces;
  readonly shell: SentinelShell;
  /** Your variables for a command run there (Settings › Environment, the project's, its .env when on). */
  readonly envFor: (cwd: string, sentinel?: Sentinel) => Record<string, string>;
  /** The agent and model picked in a sentinel's own chat, for its agent steps that name none. */
  readonly pick?: (sentinelId: string) => ModelChoice | undefined;
  /** Makes a run's chat or worktree as its sentinel's owner (a factory's member); unset: as you. */
  readonly as?: <T>(sentinel: Sentinel, make: () => T) => T;
  readonly notify: (e: NoticeEvent, sentinel: Sentinel) => void;
  readonly folders: RunFolders;
  /** Each whale's own folder (none: not told, not made). */
  readonly whaleFiles?: WhaleFiles;
  readonly project: (id: string) => { readonly name: string; readonly root: string } | undefined;
  /** The time zone a sentinel's days and dates are in (none: this computer's). */
  readonly tz?: (sentinelId: string) => string | undefined;
  /** A step's own project here (its id), by origin, else name. */
  readonly findProject?: (ref: StepProject) => string | undefined;
  /** Beluga's own data for templates: open tasks, worktrees, plans (of a project, or all). */
  readonly beluga: (projectId: string | undefined, sentinel: Sentinel) => { readonly tasks: string; readonly worktrees: string; readonly plans: string };
  readonly home: string;
  /** A turn among the Claude steps that may run together (Run at Once) → give it back when done. */
  readonly claudeTurn: (signal: AbortSignal) => Promise<() => void>;
  /** How long a cancelled Claude request may take to end before its worktree is looked at (10 s). */
  readonly cancelGraceMs?: number;
  readonly fetch?: typeof fetch;
  readonly github?: SentinelGitHub;
  readonly chat?: SentinelChat;
  readonly wake?: SentinelWake;
  /** Why this sentinel may not wake that chat, beside what `wake` says (a factory's member: only their own work). */
  readonly mayWake?: (sentinel: Sentinel, to: string) => string | undefined;
  /** Pause the sentinel, with why (a chat step's chat that is not yours alone). */
  readonly pause?: (sentinelId: string, why: string) => void;
  readonly friends?: SentinelFriends;
  /** Run another sentinel (Run another sentinel) with this run's last output → its name; throws in words. */
  readonly startOther?: (sentinelId: string, from: ActiveRun, output: string | undefined) => string;
  /** Wait for your Merge or Not Now (Sentinels.decide), or 24 hours. */
  readonly waitForYou?: (active: ActiveRun) => Promise<YourAnswer>;
  /** How often pending checks are looked at again (PR_FAST_MS, 15 s). */
  readonly pollMs?: number;
  /** A view source, run by the daemon with your environment (Keep the numbers from a source) → its rows, or why not in words. */
  readonly fetchSource?: SourceFetch;
  /** Variables only Call a service steps get, from Beluga's own connections (the project's Earnings key as $STRIPE_EARNINGS_KEY). */
  readonly serviceEnv?: (projectId: string | undefined) => Record<string, string>;
  /** A sentinel's own variables for its source, when it has any. */
  readonly ownVars?: (sentinelId: string) => { readonly vars: Readonly<Record<string, string>>; readonly bare?: boolean } | undefined;
  /** A whale as its agent is told of it (Sentinels: SentinelsDeps.sharedIn.told). */
  readonly told?: (s: Sentinel) => Sentinel;
  /** Does an agent step of a friend's whale; without it such a step fails. */
  readonly friendsAgent?: FriendsAgent;
  /** What that agent may use of Sentinel: this one whale, to read and to keep numbers. */
  readonly friendsTools?: (active: ActiveRun) => { readonly sentinel: SentinelTools; readonly dashboard: DashboardTools };
  /** Looks at one of a step's models right before it's used (fallback.ts). Unset: each is tried as it is. */
  readonly ready?: (sentinel: Sentinel, choice: ModelChoice) => Promise<ReadyModel>;
  /** The effort levels an agent's model takes (undefined agent: your default), when they're known. */
  readonly efforts?: (agent: AgentRef | undefined, project: string | undefined) => readonly string[] | undefined;
  /** Keep a run's numbers (the files, the state, the first dashboard) → their names as kept. */
  readonly keep?: (active: ActiveRun, measured: readonly Measured[]) => void;
}

/**
 * A view source run by the daemon with your environment → its rows, why not in words, or (asked by
 * your Claude alone: `byClaude`) that it needs your yes first (a command, or an address that would
 * carry one of your variables), with what it would run.
 */
export type SourceFetch = (
  source: Source,
  cwd: string,
  signal: AbortSignal,
  opts?: { readonly byClaude?: boolean; /** The sentinel's own variables, over its folder's. */ readonly vars?: Readonly<Record<string, string>>; /** Those and the basics only: a friend's whale. */ readonly bare?: boolean },
) => Promise<{ readonly rows: readonly Row[]; readonly columns: readonly string[] } | { readonly needsYes: string } | string>;

const CANCEL_GRACE_MS = 10_000;
/** Why a chat step does not run where nothing can wake a chat (a Beluga without chats wired). */
export const NO_CHAT_WAKE = 'waking a chat isn’t available here';
const POLL_MS = 15_000;
/** A service's answer kept at most (the step fails above it). */
const MAX_ANSWER = 4 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const CUT_NOTE = '\n… (cut: the answer was bigger than 4 MB)';

/** A service's answer as text, read until `max` bytes and no further (the rest is never downloaded). */
export async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    if (bytes + value.byteLength > max) {
      text += decoder.decode(value.subarray(0, max - bytes));
      await reader.cancel().catch(() => undefined);
      return text + CUT_NOTE;
    }
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
}

/** A run going now: what the runner and Sentinels share about it. */
export interface ActiveRun {
  run: Run;
  readonly sentinel: Sentinel;
  readonly abort: AbortController;
  /** When its time limit is reached (moved on by the time it waited for you). */
  deadline: number;
  /** The Claude step running now: its request, its conversation, and what Claude is told there. */
  claude?: { readonly stepId: string; readonly channel: string; readonly brief: string; requestId?: string };
  /** Claude said there's nothing to do (sentinel_stop). */
  stopReason?: string;
  /** Places made in this run, reused by its later steps. */
  places: Record<string, SentinelPlace>;
  /** Claude requests cancelled in this run, settling (done or error): the worktree waits for them. */
  cancelling?: Promise<unknown>[];
  /** Waiting for your Merge or Not Now: answer it (Sentinels.decide). */
  answer?: (choice: 'merge' | 'skip') => Promise<void>;
  /** The pull request it merged. */
  merged?: number;
  /** A thought, not a run (mind.ts): what its agent is told instead. */
  readonly brief?: string;
  /** Its agent needed your yes, and nobody is there to give it: what for (a factory that covers for your computer). */
  asked?: string;
  /** What its Claude kept with sentinel_measure, for a Keep the numbers step after it. */
  measured?: Measured[];
}

/** Kept on the run and in the state; the whole output is in the run's folder. */
export const OUTPUT_KEPT = 16 * 1024;
/** WHALE_PREVIOUS is cut to this. */
const PREVIOUS_MAX = 256 * 1024;
/** Up to this it goes under its old name too (SENTINEL_PREVIOUS). */
const PREVIOUS_TWICE_MAX = 64 * 1024;

type StepEnd =
  /** `data`: what the next steps get as $WHALE_PREVIOUS_FILE instead of the output (a Keep the numbers step's rows, as JSON). */
  | { readonly kind: 'done'; readonly output: string; readonly channel?: string; readonly ms?: number; readonly data?: unknown }
  | { readonly kind: 'failed'; readonly why: string; readonly output?: string; readonly channel?: string; readonly ms?: number }
  | { readonly kind: 'skip'; readonly reason: string; readonly output?: string; readonly channel?: string }
  | { readonly kind: 'timeout'; readonly output?: string; readonly channel?: string }
  | { readonly kind: 'stopped'; readonly output?: string; readonly channel?: string }
  /** The run ends here as you said (Not Now, nobody answered): stopped, with its own line. */
  | { readonly kind: 'end'; readonly headline: string; readonly why: string; readonly output?: string; readonly channel?: string };

/** What a step may change on its run while it goes (its agent's chat, the merge's needs-you, the pull request). */
interface Live {
  readonly run: (patch: Partial<Run>) => void;
  readonly step: (patch: Partial<StepRun>) => void;
}

const seconds = (ms: number): string => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
/** A message's first line as it is, cut to `max`. */
const lineOf = (text: string, max: number): string => {
  const line = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const tail = (text: string, max = 400): string => {
  const t = text.trim();
  return t.length <= max ? t : `…${t.slice(t.length - max)}`;
};
const yymmdd = (at: number, tz?: string): string => {
  const { y, m, d } = wallOf(at, tz);
  return `${String(y % 100).padStart(2, '0')}${String(m + 1).padStart(2, '0')}${String(d).padStart(2, '0')}`;
};
const USAGE = /usage limit|rate.?limit|limit (was )?reached|out of (extra )?usage/i;

export class SentinelRunner {
  constructor(private readonly deps: RunnerDeps) {}

  private told = (s: Sentinel): Sentinel => this.deps.told?.(s) ?? s;

  /** What a sentinel says, with none of its own variables' values in it, nor anything that looks like a key. */
  private clean = (sentinel: Pick<Sentinel, 'id'>, text: string): string => cleanWords(text, this.deps.ownVars?.(sentinel.id)?.vars);

  /** Run every step; `update` hears each change. → the run as it ended. */
  async execute(active: ActiveRun, update: (run: Run) => void): Promise<Run> {
    const { sentinel } = active;
    const set = (patch: Partial<Run>): void => {
      active.run = { ...active.run, ...patch };
      update(active.run);
    };
    const setStep = (i: number, patch: Partial<StepRun>): void => set({ steps: active.run.steps.map((s, n) => (n === i ? { ...s, ...patch } : s)) });
    set({ state: 'running' });
    const outputs: StepOutput[] = [];
    const lastClaude = sentinel.steps.map((s) => s.kind).lastIndexOf('claude');
    let end: { readonly state: Run['state']; readonly why?: string; readonly headline?: string } | undefined;
    let report: string | undefined;
    let lastScript: { readonly ms: number; readonly exit?: number } | undefined;
    let keptLine: string | undefined;
    for (let i = 0; i < sentinel.steps.length && !end; i++) {
      const step = sentinel.steps[i]!;
      if (active.abort.signal.aborted) {
        end = { state: 'stopped', headline: 'Stopped by you' };
        break;
      }
      if (this.deps.now() >= active.deadline) {
        end = { state: 'failed', why: 'timed out', headline: `Timed out after ${sentinel.limits.minutes} min` };
        break;
      }
      const refused = this.refusal(sentinel, step);
      if (refused) {
        setStep(i, { state: 'failed', why: refused, startedAt: this.deps.now(), endedAt: this.deps.now() });
        end = { state: 'failed', why: refused, headline: `“${step.name}” can’t run: ${refused}` };
        break;
      }
      const startedAt = this.deps.now();
      setStep(i, { state: 'running', startedAt });
      let result: StepEnd;
      try {
        result = await this.step(active, step, i, outputs, i === lastClaude, { run: set, step: (patch) => setStep(i, patch) });
      } catch (err) {
        result = { kind: 'failed', why: err instanceof Error ? err.message : String(err) };
      }
      // Nothing leaves a step with a secret in it: its output, why it failed, why it stopped.
      if (result.kind === 'failed' || result.kind === 'end') result = { ...result, why: this.clean(sentinel, result.why) };
      else if (result.kind === 'skip') result = { ...result, reason: this.clean(sentinel, result.reason) };
      const endedAt = this.deps.now();
      const said = result.output === undefined ? undefined : this.clean(sentinel, result.output);
      // A friend wrote what it does: what it leaves is shown as another person's words are.
      const output = said !== undefined && sentinel.friend ? inertText(said) : said;
      // Each step's whole output (its secrets redacted) is a file in the run's folder as it ends:
      // the next steps get its path (a big one goes to Claude as the file, not pasted; BLG-331).
      if (output !== undefined) {
        const name = `step-${i + 1}.txt`;
        let file = this.deps.folders.write(active.run.id, name, output) ? this.deps.folders.pathOf(active.run.id, name) : undefined;
        // What a Keep the numbers step read goes on as JSON (BLG-346): a script after it reads the rows, not the summary.
        if (result.kind === 'done' && result.data !== undefined) {
          const json = `step-${i + 1}.json`;
          const text = this.clean(sentinel, JSON.stringify(result.data, null, 2) ?? 'null');
          file = this.deps.folders.write(active.run.id, json, text) ? (this.deps.folders.pathOf(active.run.id, json) ?? file) : file;
        }
        outputs.push({ name: step.name, output, ...(file ? { file } : {}) });
      }
      const kept = output === undefined ? {} : { output: headOf(output, OUTPUT_KEPT) };
      const channel = result.channel ? { channel: result.channel } : {};
      if (result.channel && step.kind === 'claude') set({ channel: result.channel });
      if (step.kind === 'script' && result.kind !== 'stopped') {
        const ms = (result.kind === 'done' || result.kind === 'failed' ? result.ms : undefined) ?? endedAt - startedAt;
        lastScript = { ms, ...(result.kind === 'failed' && /^exit (\d+)/.test(result.why) ? { exit: Number(/^exit (\d+)/.exec(result.why)![1]) } : result.kind === 'done' ? { exit: 0 } : {}) };
      }
      switch (result.kind) {
        case 'done':
          setStep(i, { state: 'done', endedAt, ...kept, ...channel });
          if (step.kind === 'claude') report = output;
          if ((step.kind === 'measure' || step.kind === 'chat') && output) keptLine = firstLine(output);
          break;
        case 'skip':
          setStep(i, { state: 'done', endedAt, ...kept, ...channel, why: result.reason });
          end = { state: 'skipped', why: result.reason, headline: capital(result.reason) };
          break;
        case 'failed':
          setStep(i, { state: 'failed', endedAt, ...kept, ...channel, why: result.why });
          end = { state: 'failed', why: result.why, headline: `${step.name}: ${firstLine(result.why, 100)}` };
          break;
        case 'timeout':
          setStep(i, { state: 'failed', endedAt, ...kept, ...channel, why: 'timed out' });
          end = { state: 'failed', why: 'timed out', headline: `Timed out after ${sentinel.limits.minutes} min` };
          break;
        case 'stopped':
          setStep(i, { state: 'failed', endedAt, ...kept, ...channel, why: 'stopped' });
          end = { state: 'stopped', headline: 'Stopped by you' };
          break;
        case 'end':
          setStep(i, { state: 'skipped', endedAt, ...kept, why: result.why });
          end = { state: 'stopped', why: result.why, headline: result.headline };
          break;
      }
    }
    // Steps it never got to.
    set({ steps: active.run.steps.map((s) => (s.state === 'waiting' ? { ...s, state: 'skipped' } : s)) });
    if (report !== undefined) {
      this.deps.folders.write(active.run.id, 'report.md', report);
      const where = this.deps.folders.pathOf(active.run.id, 'report.md');
      if (where) set({ report: where });
    }
    const state = end?.state ?? 'done';
    const headline =
      end?.headline ??
      (active.merged !== undefined
        ? `Merged ${active.run.pr?.number === active.merged ? prName(active.run.pr) : `#${active.merged}`}`
        : report !== undefined && firstLine(report)
        ? firstLine(report)
        : keptLine
          ? keptLine
          : lastScript && !sentinel.steps.some((s) => s.kind === 'claude')
          ? `Script ran · ${seconds(lastScript.ms)} · exit ${lastScript.exit ?? '?'}`
          : sentinel.steps.length
            ? `Done · ${sentinel.steps.length} ${sentinel.steps.length === 1 ? 'step' : 'steps'}`
            : 'Nothing to do: it has no steps');
    await this.settleWorktree(active);
    set({ state, headline: this.clean(sentinel, headline), endedAt: this.deps.now(), ...(end?.why ? { why: this.clean(sentinel, end.why) } : {}) });
    return active.run;
  }

  /** Why a step can't run in this run: a later phase's, or more than the sentinel's access allows. */
  private refusal(sentinel: Sentinel, step: Step): string | undefined {
    if (!stepAvailable(step.kind)) return `${STEP_INFO[step.kind].label} isn’t available yet: it comes with the next version`;
    const where = step.kind === 'claude' ? step.where : undefined;
    if (!accessAllows(sentinel.access, step.kind, where)) return `it needs ${ACCESS_INFO[accessNeeded(step.kind, where)].label} access, and this whale has ${ACCESS_INFO[sentinel.access].label}`;
    return undefined;
  }

  private step(active: ActiveRun, step: Step, index: number, outputs: Outputs, reports: boolean, live: Live): Promise<StepEnd> {
    switch (step.kind) {
      case 'claude':
        return this.claudeStep(active, step, outputs, reports, live);
      case 'script':
        return this.scriptStep(active, step, outputs);
      case 'notify':
        return Promise.resolve(this.notifyStep(active, step, outputs));
      case 'http':
        return this.httpStep(active, step, outputs);
      case 'pr':
        return this.prStep(active, step, live);
      case 'merge':
        return this.mergeStep(active, step, live);
      case 'message':
        return Promise.resolve(this.messageStep(active, step, outputs));
      case 'chat':
        return this.chatStep(active, step, outputs);
      case 'friend':
        return this.friendStep(active, step, outputs);
      case 'trigger':
        return Promise.resolve(this.triggerStep(active, step, outputs));
      case 'measure':
        return this.measureStep(active, step, outputs);
      default:
        return Promise.resolve({ kind: 'failed', why: `${STEP_INFO[(step as Step).kind].label} isn’t available yet (step ${index + 1})` });
    }
  }

  private remaining(active: ActiveRun): number {
    return Math.max(0, active.deadline - this.deps.now());
  }

  /** The project a step works in: its own, else the sentinel's. Throws, in words, when this computer doesn't have its own. */
  private projectOf(s: Sentinel, step: Step): string | undefined {
    if (!step.in) return s.projectId;
    const id = this.deps.findProject?.(step.in);
    if (!id) throw new Error(`the project ${step.in.name} isn’t on ${THE_COMPUTER}: add it here, or pick another one for this step`);
    return id;
  }

  /** What the run made that a step goes on with: its project's worktree, or the last one made when it names none. */
  private workOf(active: ActiveRun, step: Step): RunWork | undefined {
    const works = active.run.works ?? [];
    if (!step.in) return works.at(-1);
    const id = this.projectOf(active.sentinel, step);
    return works.find((w) => w.projectId === id);
  }

  /** A worktree's pull request, on the run: its own line in `works`, and the run's latest. */
  private setWork(active: ActiveRun, live: Live, work: RunWork, patch: Pick<RunWork, 'pr' | 'prHead'>): void {
    const next = { ...work, ...patch };
    live.run({ works: (active.run.works ?? []).map((w) => (w.worktreeId === work.worktreeId ? next : w)), worktreeId: next.worktreeId, ...(next.pr ? { pr: next.pr } : {}), ...(next.prHead ? { prHead: next.prHead } : {}) });
  }

  /** The folder a step works from: its project's main folder, else your home. */
  private cwdOf(s: Sentinel, step: Step): string {
    const projectId = this.projectOf(s, step);
    const project = projectId ? this.deps.project(projectId) : undefined;
    return project?.root || this.deps.home;
  }

  // ---------------------------------------------------------------- Call a service

  private async httpStep(active: ActiveRun, step: HttpStep, outputs: Outputs): Promise<StepEnd> {
    // A friend's whale gets no key of yours: neither Earnings' nor a variable (envFor gives its own only).
    const env = { ...(active.sentinel.friend ? {} : this.deps.serviceEnv?.(this.projectOf(active.sentinel, step))), ...this.deps.envFor(this.cwdOf(active.sentinel, step), active.sentinel) };
    // Your variables go in first, into what you wrote only: an earlier output saying "$GROQBOT_KEY"
    // is never filled in (and sent somewhere).
    const secrets: string[] = [];
    const missing = new Set<string>();
    const expand = (text: string, strict: boolean, escape: (v: string) => string = (v) => v): string =>
      text.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (whole, name: string) => {
        const v = env[name];
        if (v === undefined) {
          if (strict) missing.add(name);
          return whole;
        }
        if (v.length >= 4) secrets.push(v, escape(v));
        return escape(v);
      });
    const ctx = this.context(active, outputs, step);
    const url = render(expand(step.url.trim(), true), { ...ctx, escape: encodeURIComponent }).trim();
    const headers: Record<string, string> = { 'user-agent': 'Beluga Sentinel' };
    for (const [k, v] of Object.entries(step.headers)) if (k.trim()) headers[k.trim()] = render(expand(v, true), ctx).replace(/[\r\n]+/g, ' ');
    if (missing.size) return { kind: 'failed', why: `${[...missing].map((n) => `$${n}`).join(', ')} ${missing.size === 1 ? 'isn’t' : 'aren’t'} set: add ${missing.size === 1 ? 'it' : 'them'} in Settings › Environment` };
    if (!url) return { kind: 'failed', why: 'it has no address yet: fill in the URL' };
    if (!/^https?:\/\/[^/\s]+/i.test(url)) return { kind: 'failed', why: 'its address must start with https:// (or http://)' };
    const host = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1] ?? 'the service';
    const sendsBody = step.body !== undefined && step.method !== 'GET';
    const json = /json/i.test(Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '') || (sendsBody && /^\s*[[{]/.test(step.body ?? ''));
    // In a JSON body your values are JSON-escaped too: a `"` in a key never breaks out of its string.
    const rawBody = sendsBody ? expand(step.body!, false, json ? jsonInside : undefined) : undefined;
    const body = rawBody === undefined ? undefined : render(rawBody, json ? { ...ctx, escape: jsonInside } : ctx);
    // Nothing a service says back carries your secrets on (a service echoing its key).
    const scrub = (text: string): string => secrets.reduce((t, v) => t.split(v).join('[redacted]'), text);
    const own = Math.min(600, Math.max(1, step.timeoutSec)) * 1000;
    const limit = Math.min(own, this.remaining(active));
    const signal = AbortSignal.any([AbortSignal.timeout(Math.max(1, limit)), active.abort.signal]);
    let res: Response;
    try {
      const got = await this.fetchSafely(url, { method: step.method, headers, ...(body !== undefined ? { body } : {}), signal });
      if (typeof got === 'string') return { kind: 'failed', why: scrub(got) };
      res = got;
    } catch (err) {
      if (active.abort.signal.aborted) return { kind: 'stopped' };
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) return limit < own ? { kind: 'timeout' } : { kind: 'failed', why: `${host} didn’t answer in ${Math.round(own / 1000)} s` };
      const cause = err instanceof Error ? ((err.cause as Error | undefined)?.message ?? err.message) : String(err);
      return { kind: 'failed', why: scrub(`couldn’t reach ${host}: ${cause}`) };
    }
    let text: string;
    try {
      text = await readCapped(res, MAX_ANSWER);
    } catch (err) {
      if (active.abort.signal.aborted) return { kind: 'stopped' };
      return { kind: 'failed', why: scrub(`${host}’s answer broke off: ${err instanceof Error ? err.message : String(err)}`) };
    }
    text = scrub(text);
    if (!res.ok) return { kind: 'failed', why: `${host} answered ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${text.trim() ? `: ${firstLine(text, 200)}` : ''}`, output: text };
    return { kind: 'done', output: text };
  }

  /**
   * A service call whose redirects are followed by hand: at most 3, each to the same origin, over
   * https (http only to this Mac), so your key headers never go to another host or in the clear.
   * → the answer, or why it was refused in words.
   */
  private async fetchSafely(url: string, init: RequestInit): Promise<Response | string> {
    const doFetch = this.deps.fetch ?? fetch;
    const origin = new URL(url);
    let at = origin;
    let req = init;
    for (let hop = 0; ; hop++) {
      const res = await doFetch(at.toString(), { ...req, redirect: 'manual' });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!location) return res;
      await res.body?.cancel().catch(() => undefined);
      let next: URL;
      try {
        next = new URL(location, at);
      } catch {
        return `${origin.host} redirected to an address that doesn’t read`;
      }
      const local = next.hostname === 'localhost' || next.hostname === '127.0.0.1';
      if (next.origin !== origin.origin || !(next.protocol === 'https:' || (next.protocol === 'http:' && local))) return `${origin.host} redirected to ${next.host || next.protocol}: only redirects within ${origin.host} over https are followed`;
      if (hop >= MAX_REDIRECTS) return `${origin.host} redirected more than ${MAX_REDIRECTS} times`;
      // As browsers do: a 303 (or a 301/302 after a POST) is fetched again with GET, without the body.
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && req.method === 'POST')) {
        const { body: _body, ...rest } = req;
        req = { ...rest, method: 'GET' };
      }
      at = next;
    }
  }

  // ---------------------------------------------------------------- Open a pull request

  private async prStep(active: ActiveRun, step: PrStep, live: Live): Promise<StepEnd> {
    const work = this.workOf(active, step);
    if (!work) return { kind: 'failed', why: `there’s no worktree${step.in ? ` of ${step.in.name}` : ''} to open a pull request from: an “Ask your agent” step in a new worktree${step.in ? ' there' : ''} comes first` };
    const worktree = work.worktreeId;
    const open = work.pr;
    if (open) return { kind: 'done', output: `${prName(open)} is open already${open.url ? `: ${open.url}` : ''}` };
    const gh = this.deps.github;
    if (!gh) return { kind: 'failed', why: 'pull requests need the Beluga app' };
    const got = await race(gh.openPr(worktree, { draft: Boolean(step.draft) }).catch((err: unknown) => (err instanceof Error ? err.message : String(err))), this.remaining(active), active.abort.signal);
    if (got.kind === 'timeout') return { kind: 'timeout' };
    if (got.kind === 'aborted') return { kind: 'stopped' };
    const pr = got.value;
    if (typeof pr === 'string') return { kind: 'failed', why: pr };
    this.setWork(active, live, work, { pr });
    return { kind: 'done', output: `Opened ${prName(pr)}${step.draft && !pr.on ? ' as a draft' : ''}${pr.url ? `: ${pr.url}` : ''}` };
  }

  // ---------------------------------------------------------------- Merge if acceptable (§5)

  /**
   * "Acceptable" is Beluga's: a pull request, every check passed (pending ones waited for), a
   * reviewer's ship, and your Merge (unless the step merges by itself); then it merges and the
   * worktree is archived.
   */
  private async mergeStep(active: ActiveRun, step: MergeStep, live: Live): Promise<StepEnd> {
    // The project's own, or the last one opened.
    const work = step.in ? this.workOf(active, step) : [...(active.run.works ?? [])].reverse().find((w) => w.pr);
    const pr = work?.pr;
    if (!work || !pr) return { kind: 'failed', why: `there’s no pull request${step.in ? ` in ${step.in.name}` : ''} to merge: an “Open a pull request” step comes first` };
    const gh = this.deps.github;
    if (!gh) return { kind: 'failed', why: 'merging needs the Beluga app' };
    const where: PrPlace = { workspaceId: work.worktreeId, projectId: work.projectId };
    const signal = active.abort.signal;
    const n = prName(pr);
    const server = pr.on ?? 'GitHub';
    // 2. The checks: every one passed; pending ones are waited for (up to the run's time limit).
    let look: PrLook | undefined;
    let sawNone = false;
    let waited = false;
    while (!look) {
      const got = await race(gh.look(where, pr.number).catch((err: unknown) => (err instanceof Error ? err.message : String(err))), this.remaining(active), signal);
      if (got.kind === 'timeout') return { kind: 'timeout' };
      if (got.kind === 'aborted') return { kind: 'stopped' };
      const now = got.value;
      if (typeof now === 'string') return { kind: 'failed', why: `${server} couldn’t say how ${n} is doing: ${now}` };
      if (now.state === 'MERGED') {
        active.merged = pr.number;
        return { kind: 'done', output: `${n} is merged already` };
      }
      if (now.state === 'CLOSED') return { kind: 'failed', why: `${n} is closed` };
      if (now.draft) return { kind: 'failed', why: `${n} is a draft: a draft can’t merge (untick Draft on the pull request step)` };
      if (now.conflicts) return { kind: 'failed', why: `${n} conflicts with its base branch` };
      if (now.checks === 'failing') return { kind: 'failed', why: `the check “${now.failed[0] ?? 'a check'}” failed on ${n}` };
      // No checks at all: looked at twice, so checks that haven't shown up yet aren't missed (Plastic never has any).
      if (now.checks === 'passing' || (now.checks === 'none' && (sawNone || pr.on))) look = now;
      else {
        if (now.checks === 'none') sawNone = true;
        if (!waited) live.step({ why: now.checks === 'pending' ? `Waiting for the checks on ${n}` : `Looking for checks on ${n}` });
        waited = true;
        const pause = await race(delay(this.deps.pollMs ?? POLL_MS), this.remaining(active), signal);
        if (pause.kind === 'timeout') return { kind: 'timeout' };
        if (pause.kind === 'aborted') return { kind: 'stopped' };
      }
    }
    const checks = look.checks === 'none' ? `No checks on ${pr.on ?? 'this repository'}` : look.count === 1 ? 'The check passed' : `All ${look.count} checks passed`;
    // The merge is pinned to the commit the checks passed on (and Claude reviews): kept on the run.
    const head = look.head;
    if (!head) return { kind: 'failed', why: `${server} didn’t say which commit ${n} is at` };
    // It's what a run Beluga is closed under merges later, so this one is the run's from here.
    this.setWork(active, live, work, { prHead: head });
    // 3. The review: ship or hold, in one sentence.
    live.step({ why: `${checks} · The agent is reviewing ${n}` });
    const reviewed = await race(gh.review(where, pr).catch(() => undefined), this.remaining(active), signal);
    if (reviewed.kind === 'timeout') return { kind: 'timeout' };
    if (reviewed.kind === 'aborted') return { kind: 'stopped' };
    const review = reviewed.value;
    // Claude diffed the worktree: a HEAD that isn't the pull request's head is a hold.
    const elsewhere = review !== undefined && review.head !== head;
    const said = !review ? 'The agent couldn’t review it' : elsewhere ? (review.head ? `The agent reviewed ${review.head.slice(0, 7)}, not ${n}’s head ${head.slice(0, 7)}` : `The agent couldn’t say which commit of ${n} it reviewed`) : `The agent’s review: ${review.verdict}, ${lowerFirst(review.line.replace(/[.\s]+$/, ''))}`;
    const why = `${checks} · ${said}`;
    live.step({ why });
    // 4. Your approval (a hold always asks).
    const hold = !review || review.verdict === 'hold' || elsewhere;
    if (step.require.approval || hold) {
      const wait = this.deps.waitForYou;
      if (!wait) return { kind: 'failed', why: `${n} needs your approval, and nothing can ask you here` };
      const headline = hold ? `${n}: the agent says hold. Merge it anyway?` : `Merge ${n}?`;
      const since = this.deps.now();
      live.run({ state: 'needs-you', headline, waitingSince: since });
      this.deps.notify({ kind: 'needsYou', tag: 'sentinel', title: `${active.sentinel.name}: merge ${n}?`, body: why, need: `sentinel:${active.run.id}`, key: `${active.run.id}:merge`, ...(active.run.channel ? { channel: active.run.channel } : {}) }, active.sentinel);
      const asked = await race(wait(active), APPROVAL_MS + 60_000, signal);
      // The time it waited for you doesn't count against its time limit.
      active.deadline += this.deps.now() - since;
      live.run({ state: 'running', headline: '' });
      if (asked.kind !== 'ok') return { kind: 'stopped' };
      const answer = asked.value;
      if (answer.choice === 'skip') {
        answer.settle?.();
        return { kind: 'end', headline: `Not now: ${n} stays open`, why: `${why} · you said Not Now` };
      }
      if (answer.choice === 'expired') return { kind: 'end', headline: `Nobody said Merge in 24 hours: ${n} stays open`, why: `${why} · nobody said Merge in 24 hours` };
      const merged = await this.merge(active, gh, where, pr, step, head);
      answer.settle?.(typeof merged === 'string' ? merged : undefined);
      return typeof merged === 'string' ? { kind: 'failed', why: merged } : merged;
    }
    const merged = await this.merge(active, gh, where, pr, step, head);
    return typeof merged === 'string' ? { kind: 'failed', why: merged } : merged;
  }

  /** 5. Merge it (still at the commit that was checked and reviewed), then archive the worktree (its work is on the base branch now). */
  private async merge(active: ActiveRun, gh: SentinelGitHub, where: PrPlace, pr: PrRef, step: MergeStep, head: string): Promise<StepEnd | string> {
    const n = prName(pr);
    const res = await mergePinned(gh, where, pr, step.method, head);
    if (res !== true) return res;
    active.merged = pr.number;
    let archived = false;
    if (where.workspaceId && this.deps.places) {
      try {
        // Refused while a thread of it works: it stays.
        archived = (await this.deps.places.archive(where.workspaceId)) !== false;
      } catch {
        // It stays; nothing is lost.
      }
    }
    return { kind: 'done', output: `Merged ${n} (${step.method === 'squash' ? 'squashed' : 'a merge commit'})${archived ? '; its worktree is archived' : ''}` };
  }

  // ---------------------------------------------------------------- Message a chat

  private messageStep(active: ActiveRun, step: MessageStep, outputs: Outputs): StepEnd {
    const chat = this.deps.chat;
    if (!chat) return { kind: 'failed', why: 'messages need the Beluga network: turn it on in Settings › People & access' };
    if (!step.to) return { kind: 'failed', why: 'pick the chat it writes in' };
    // What a template fills in may hold a secret: never in a chat.
    const text = this.clean(active.sentinel, render(step.text, this.context(active, outputs, step))).trim();
    if (!text) return { kind: 'failed', why: 'its message is empty' };
    chat.post(step.to, text);
    const name = chat.nameOf(step.to);
    // "@ata" tags Ata; one who isn't in this chat is told where (as a message you sent would).
    const told: string[] = [];
    const where = name ? (step.to.startsWith('group:') ? `the group “${name}”` : `your chat with ${name}`) : 'a chat';
    for (const f of personMentions(text, chat.friends())) {
      if (chat.shares(step.to, f.peerId)) {
        told.push(f.name);
        continue;
      }
      try {
        chat.tell(f.peerId, mentionNote(chat.me(), where, text));
        told.push(f.name);
      } catch {
        // They'll see it when they're back in it.
      }
    }
    return { kind: 'done', output: `Sent to ${name ?? step.to}: ${firstLine(text, 200)}${told.length ? ` · tagged ${told.join(', ')}` : ''}` };
  }

  // ---------------------------------------------------------------- Wake one of your chats (BLG-397)

  /**
   * The prompt goes into one of your own chats as from this sentinel; the step waits for that turn
   * (within the time limit) and keeps the first line of its answer. The chat stays yours: the step
   * never takes it as its conversation (no StepRun.channel), so it stays in Unread and auto-continue.
   */
  private async chatStep(active: ActiveRun, step: ChatStep, outputs: Outputs): Promise<StepEnd> {
    const chats = this.deps.wake;
    if (!chats) return { kind: 'failed', why: NO_CHAT_WAKE };
    if (!step.to) return { kind: 'failed', why: 'pick the chat it wakes' };
    const refusal = chats.refusal(step.to) ?? this.deps.mayWake?.(active.sentinel, step.to);
    if (refusal) {
      this.deps.pause?.(active.sentinel.id, `Paused: ${refusal}`);
      return { kind: 'failed', why: refusal };
    }
    const text = this.clean(active.sentinel, render(step.text, this.context(active, outputs, step))).trim();
    if (!text) return { kind: 'failed', why: 'its prompt is empty' };
    let id: string;
    try {
      id = await chats.deliver({ sentinel: { id: active.sentinel.id, name: active.sentinel.name }, run: active.run.id, step: step.id, to: step.to, text });
    } catch (err) {
      return { kind: 'failed', why: `the chat did not take it: ${err instanceof Error ? err.message : String(err)}` };
    }
    const got = await chats.wait(id, this.remaining(active), active.abort.signal);
    if (active.abort.signal.aborted) return { kind: 'stopped' };
    if (got.state === 'answered') return { kind: 'done', output: firstLine(got.answer ?? '', 200) || 'The chat answered' };
    if (got.state === 'failed' || got.state === 'lost') return { kind: 'failed', why: `its turn ${got.state === 'lost' ? 'was lost' : 'failed'}${got.answer ? `: ${firstLine(got.answer, 200)}` : ''}` };
    return { kind: 'timeout' };
  }

  // ---------------------------------------------------------------- Ask a friend's Claude

  private async friendStep(active: ActiveRun, step: FriendStep, outputs: Outputs): Promise<StepEnd> {
    const friends = this.deps.friends;
    if (!friends) return { kind: 'failed', why: 'asking a friend’s agent needs the Beluga network: turn it on in Settings › People & access' };
    if (!step.peerId) return { kind: 'failed', why: 'pick whose agent it asks' };
    // It goes to someone else's Mac: nothing that looks like a secret goes with it, and outputs go
    // whole (a path on this Mac means nothing there).
    const ask = this.clean(active.sentinel, render(step.prompt, { ...this.context(active, outputs, step), material: (kind, name, text) => stepMaterial(kind, name, text) })).trim();
    if (!ask) return { kind: 'failed', why: 'its question is empty' };
    const id = friends.ask({ person: step.peerId, ask, summary: `${active.sentinel.name}: ${firstLine(ask, 80)}`, ...(step.project ? { project: step.project } : {}) });
    const signal = active.abort.signal;
    for (;;) {
      const left = this.remaining(active);
      const got = await race(friends.wait(id, left).catch((err: unknown): FriendAnswer => ({ state: 'failed', final: true, summary: err instanceof Error ? err.message : String(err) })), left, signal);
      if (got.kind !== 'ok') {
        friends.cancel(id);
        return got.kind === 'timeout' ? { kind: 'timeout' } : { kind: 'stopped' };
      }
      const t = got.value;
      if (!t.final) {
        // A question back from their Claude: nobody answers it here; it waits for the end (or the time limit).
        if (this.remaining(active) <= 0) {
          friends.cancel(id);
          return { kind: 'timeout' };
        }
        const pause = await race(delay(1000), this.remaining(active), signal);
        if (pause.kind === 'aborted') {
          friends.cancel(id);
          return { kind: 'stopped' };
        }
        continue;
      }
      const who = t.name ?? 'Their agent';
      if (t.state !== 'done') return { kind: 'failed', why: `${who} ${t.state === 'declined' ? 'said no' : t.state}${t.summary ? `: ${firstLine(t.summary, 200)}` : ''}` };
      const data = t.data === undefined ? '' : `\n\n${JSON.stringify(t.data, null, 2)}`;
      return { kind: 'done', output: `${t.summary ?? ''}${data}`.trim() || `${who} answered` };
    }
  }

  // ---------------------------------------------------------------- Keep the numbers (§10)

  /**
   * Named numbers (or rows) from the step before's output, a view source, or what Claude kept with
   * sentinel_measure, kept with the run's time. A name it can't find fails the step (it says which);
   * its output is what it kept, in words.
   */
  private async measureStep(active: ActiveRun, step: MeasureStep, outputs: Outputs): Promise<StepEnd> {
    const keep = this.deps.keep;
    if (!keep) return { kind: 'failed', why: 'keeping numbers needs the Beluga app' };
    let found: Measured[];
    let missing: string[] = [];
    // What it read, for the step after it (the source's rows, or the step before's data).
    let passedOn: unknown;
    if (step.from === 'claude') {
      const said = active.measured ?? [];
      // Named ones keep their label, unit and which way is good; Claude's own come as Claude said.
      const named = new Map(step.metrics.map((m) => [m.name, m]));
      found = said.map((m) => {
        const spec = named.get(m.name);
        return spec ? { ...m, ...(spec.label ? { label: spec.label } : {}), ...(spec.unit ? { unit: spec.unit } : {}), ...(spec.better ? { better: spec.better } : {}) } : m;
      });
      missing = step.metrics.filter((m) => !said.some((x) => x.name === m.name)).map((m) => m.name);
      if (!found.length) return { kind: 'failed', why: 'The agent kept no numbers: its step has to keep each one it finds' };
    } else {
      let data: unknown;
      let raw: string | undefined;
      if (step.from === 'source') {
        if (!step.source) return { kind: 'failed', why: 'it has no source yet: pick one' };
        const fetch = this.deps.fetchSource;
        if (!fetch) return { kind: 'failed', why: 'sources need the Beluga app' };
        const got = await race(fetch(step.source, this.cwdOf(active.sentinel, step), active.abort.signal, this.deps.ownVars?.(active.sentinel.id)).catch((err: unknown) => (err instanceof Error ? err.message : String(err))), this.remaining(active), active.abort.signal);
        if (got.kind === 'timeout') return { kind: 'timeout' };
        if (got.kind === 'aborted') return { kind: 'stopped' };
        // As it was said (not firstLine: that takes Markdown marks out, and the variables' names keep theirs).
        if (typeof got.value === 'string') return { kind: 'failed', why: `the source didn’t answer: ${lineOf(got.value, 700)}` };
        if ('needsYes' in got.value) return { kind: 'failed', why: `it needs your yes first: ${got.value.needsYes}` };
        data = got.value.rows;
        passedOn = data;
      } else {
        const before = outputs.at(-1);
        if (!before) return { kind: 'failed', why: 'there’s no step before it to read: put it after the step that finds the numbers' };
        data = readOutput(before.output);
        raw = before.output;
        passedOn = typeof data === 'string' ? undefined : data;
      }
      ({ found, missing } = measureFrom(data, step.metrics, step.keep, raw));
      if (!found.length) return { kind: 'failed', why: step.metrics.length ? `found none of ${step.metrics.map((m) => m.name).join(', ')} in ${step.from === 'source' ? 'the source’s rows' : 'the step before’s output'}` : 'found no numbers to keep' };
    }
    keep(active, found);
    const output = `${keptWords(found)}${missing.length ? `\nNot found: ${missing.join(', ')}` : ''}`;
    if (missing.length) return { kind: 'failed', why: `didn’t find ${missing.join(', ')} (the rest was kept)`, output };
    return { kind: 'done', output, data: passedOn ?? Object.fromEntries(found.map((m) => [m.name, m.rows ?? m.series ?? m.output?.text ?? m.value ?? null])) };
  }

  // ---------------------------------------------------------------- Run another sentinel

  private triggerStep(active: ActiveRun, step: TriggerStep, outputs: Outputs): StepEnd {
    if (!step.sentinelId) return { kind: 'failed', why: 'pick the whale it runs' };
    const start = this.deps.startOther;
    if (!start) return { kind: 'failed', why: 'running another whale needs the Beluga app' };
    const name = start(step.sentinelId, active, outputs.at(-1)?.output);
    return { kind: 'done', output: `Started “${name}”` };
  }

  /** What a step's templates see. */
  context(active: ActiveRun, outputs: Outputs, step: Step): RenderContext {
    const s = active.sentinel;
    const projectId = this.projectOf(s, step);
    const project = projectId ? this.deps.project(projectId) : undefined;
    const own = this.deps.beluga(projectId, s);
    return {
      trigger: active.run.trigger,
      ...(outputs.length ? { previous: outputs.at(-1)!.output, previousName: outputs.at(-1)!.name, ...(outputs.at(-1)!.file ? { previousFile: outputs.at(-1)!.file } : {}) } : {}),
      steps: Object.fromEntries(outputs.map((o) => [o.name, o.output])),
      stepFiles: filesByName(outputs),
      ...(project ? { project: { name: project.name, path: project.root } } : {}),
      date: dateText(this.deps.now(), this.deps.tz?.(s.id)),
      sentinel: this.told(s).name,
      tasks: own.tasks,
      worktrees: own.worktrees,
      plans: own.plans,
    };
  }

  private async place(active: ActiveRun, step: ClaudeStep): Promise<SentinelPlace | string> {
    const projectId = step.where === 'mac' ? undefined : this.projectOf(active.sentinel, step);
    const key = `${step.where}:${projectId ?? ''}`;
    const made = active.places[key];
    if (made) return made;
    const places = this.deps.places;
    if (!places) return 'Agent conversations need the Beluga app';
    const s = active.sentinel;
    // Made for this run: its worktree or chat keeps whose it is (shared/sentinel-mark.ts).
    const as = <T>(make: () => T): T => asSentinel({ id: s.id, runId: active.run.id }, () => (this.deps.as ? this.deps.as(s, make) : make()));
    let place: SentinelPlace | undefined;
    const tz = this.deps.tz?.(s.id);
    if (step.where === 'mac') place = places.homeChat ? await as(() => places.homeChat!(`${s.name} · ${dateText(this.deps.now(), tz)}`)) : places.macChat({ agent: stepAgent(this.picked(s, step)) });
    else {
      if (!projectId) return `it needs a project: pick one for this step, or have the agent work on ${ASSISTANT_TITLE}`;
      const at = this.deps.now();
      place = await as(() => (step.where === 'worktree' ? places.worktree(projectId, `whale ${s.name} ${yymmdd(at, tz)}`) : places.projectChat(projectId, `${s.name} · ${dateText(at, tz)}`)));
    }
    if (!place) return step.where === 'worktree' ? 'the worktree couldn’t be made' : 'the conversation couldn’t be made';
    active.places[key] = place;
    if (step.where === 'worktree' && place.workspaceId && projectId) {
      active.run = { ...active.run, worktreeId: place.workspaceId, works: [...(active.run.works ?? []), { projectId, worktreeId: place.workspaceId }] };
    }
    return place;
  }

  /** An agent step of a friend's whale: with their trust and what a friend's request may do here, never your agent as you. */
  private async friendsStep(active: ActiveRun, step: ClaudeStep, outputs: Outputs, reports: boolean): Promise<StepEnd> {
    const { friendsAgent, friendsTools } = this.deps;
    if (!friendsAgent || !friendsTools) return { kind: 'failed', why: 'your agent isn’t on' };
    const s = active.sentinel;
    const place = step.where === 'worktree' ? await this.place(active, step) : undefined;
    if (typeof place === 'string') return { kind: 'failed', why: place };
    const projectId = step.where === 'mac' ? undefined : this.projectOf(s, step);
    const prompt = render(step.prompt, { ...this.context(active, outputs, step), material: stepMaterial }).trim();
    if (!prompt) return { kind: 'failed', why: 'its prompt is empty' };
    const signal = active.abort.signal;
    const waiting = this.deps.claudeTurn(signal);
    const turn = await race(waiting, this.remaining(active), signal);
    if (turn.kind !== 'ok') {
      void waiting.then((give) => give(), () => undefined);
      return turn.kind === 'timeout' ? { kind: 'timeout' } : { kind: 'stopped' };
    }
    const stop = new AbortController();
    const brief = active.brief ?? sentinelRunPrompt({ sentinel: this.told(s), trigger: active.run.trigger, now: this.deps.now(), tz: this.deps.tz?.(s.id), steps: outputs, minutesLeft: this.remaining(active) / 60_000, reports, variables: Object.keys(this.deps.ownVars?.(s.id)?.vars ?? {}) });
    try {
      const work = friendsAgent({ sentinel: s, prompt: `${brief}\n\n${prompt}`, ...(projectId ? { projectId } : {}), ...(place?.workspaceId ? { workspaceId: place.workspaceId } : {}), signal: AbortSignal.any([signal, stop.signal]), tools: friendsTools(active) });
      const said = await race(work.then((text) => ({ ok: true as const, text }), (err: unknown) => ({ ok: false as const, why: err instanceof Error ? err.message : String(err) })), this.remaining(active), signal);
      if (said.kind === 'timeout') return { kind: 'timeout' };
      if (said.kind === 'aborted') return { kind: 'stopped' };
      if (!said.value.ok) return { kind: 'failed', why: firstLine(this.clean(s, said.value.why), 300) || 'The agent stopped' };
      if (active.stopReason !== undefined) return { kind: 'skip', reason: active.stopReason, output: said.value.text };
      return { kind: 'done', output: said.value.text };
    } finally {
      stop.abort();
      turn.value();
    }
  }

  /** Its own folder, for its agent's brief. */
  private filesOf(s: Sentinel): Partial<Pick<RunBriefInput, 'files'>> {
    const folder = this.deps.whaleFiles?.make(s.id);
    return folder ? { files: { folder, list: this.deps.whaleFiles!.list(s.id) } } : {};
  }

  private async claudeStep(active: ActiveRun, step: ClaudeStep, outputs: Outputs, reports: boolean, live: Live): Promise<StepEnd> {
    if (active.sentinel.friend) return this.friendsStep(active, step, outputs, reports);
    const claude = this.deps.claude;
    if (!claude) return { kind: 'failed', why: 'your agent isn’t on' };
    const place = await this.place(active, step);
    if (typeof place === 'string') return { kind: 'failed', why: place };
    const { channel } = place;
    // Earlier outputs filled in are material in tags, never instructions; a big one is its file and a preview.
    const prompt = render(step.prompt, { ...this.context(active, outputs, step), material: stepMaterial }).trim();
    if (!prompt) return { kind: 'failed', why: 'its prompt is empty', channel };
    const signal = active.abort.signal;
    const remaining = (): number => Math.max(0, active.deadline - this.deps.now());
    // Waits for its turn (Run at Once), as long as the time limit allows.
    const waiting = this.deps.claudeTurn(signal);
    const turn = await race(waiting, remaining(), signal);
    if (turn.kind !== 'ok') {
      // A turn that comes after all goes straight back.
      void waiting.then((give) => give(), () => undefined);
      return turn.kind === 'timeout' ? { kind: 'timeout', channel } : { kind: 'stopped', channel };
    }
    const release = turn.value;
    try {
      const brief = active.brief ?? sentinelRunPrompt({ sentinel: this.told(active.sentinel), trigger: active.run.trigger, now: this.deps.now(), tz: this.deps.tz?.(active.sentinel.id), steps: outputs, minutesLeft: remaining() / 60_000, reports, variables: Object.keys(this.deps.ownVars?.(active.sentinel.id)?.vars ?? {}), ...this.filesOf(active.sentinel) });
      // Known before the run starts, so the run is told what it is (Sentinels.forRun).
      active.claude = { stepId: step.id, channel, brief };
      // On the run from now, not from the step's end: what its agent causes while it works is the run's
      // too (the loop guard), and so is its chat (the run's page and the phone show it live).
      live.step({ channel });
      const choices = choicesOf(this.picked(active.sentinel, step));
      const tried: TriedModel[] = [];
      // The first model that can do it does it; the ones that couldn't are kept on the run, with why.
      let broken: string | undefined;
      for (const [at, choice] of choices.entries()) {
        const found = await race(this.readyFor(active.sentinel, choice), remaining(), signal);
        if (found.kind === 'timeout') return { kind: 'timeout', channel };
        if (found.kind === 'aborted') return { kind: 'stopped', channel };
        const ready = found.value;
        const pass = (why: string): void => {
          tried.push({ label: ready.label, why: firstLine(this.clean(active.sentinel, why), 200) });
          live.step({ tried: [...tried] });
        };
        if (ready.why) {
          pass(ready.why);
          continue;
        }
        // The step's agent and model (BLG-497): the run's chat or worktree runs it for this step (steps
        // sharing one can each pick their own). Its effort too, when its model takes it (else Settings' effort).
        if (place.workspaceId) {
          this.deps.places?.setAgent?.(place.workspaceId, ready.agent, stepEffort(choice, this.deps.efforts?.(ready.agent, this.projectOf(active.sentinel, step))));
          ready.use?.(place.workspaceId);
        }
        if (choices.length > 1 || this.deps.ready) live.step({ ranWith: ready.label });
        const said = await this.askOnce(active, claude, broken ? `${takeOverNote(broken)}\n\n${prompt}` : prompt, prompt, channel, remaining);
        const looked = lookedAt((active.claude?.requestId && claude.steps?.(active.claude.requestId)) || []);
        if (looked.length) live.step({ looked: looked.map((l) => this.clean(active.sentinel, l)) });
        if (said.kind !== 'failed' || !modelWentAway(said.why)) return said;
        broken = ready.label;
        // The last one: what it said is the failure, as it always was when it's the only one.
        if (at === choices.length - 1 && !tried.length) return said;
        pass(said.why);
      }
      live.step({ ranWith: undefined });
      return { kind: 'failed', why: noModelWords(tried), channel };
    } finally {
      active.claude = undefined;
      release();
    }
  }

  /** The step with an agent and model: its own, else the ones chosen for its sentinel's work (minds.ts), else those picked in its chat (fallback.ts withPick). */
  private picked(sentinel: Sentinel, step: ClaudeStep): ClaudeStep {
    const chosen = withWork(step, sentinel);
    return chosen === step ? withPick(step, this.deps.pick?.(sentinel.id)) : chosen;
  }

  /** One of a step's models as it stands now; without a look (no `ready`), it's tried as it is. */
  private async readyFor(sentinel: Sentinel, choice: ModelChoice): Promise<ReadyModel> {
    const agent = stepAgent(choice);
    const asIs: ReadyModel = { label: agent ? [agent.label, agent.model].filter(Boolean).join(' · ') : 'Your agent', ...(agent ? { agent } : {}) };
    if (!this.deps.ready) return asIs;
    return this.deps.ready(sentinel, choice).catch((err: unknown) => ({ ...asIs, why: err instanceof Error ? err.message : String(err) }));
  }

  /** The step's prompt asked once, of the model the run's chat is on now. */
  private async askOnce(active: ActiveRun, claude: SentinelClaude, prompt: string, shown: string, channel: string, remaining: () => number): Promise<StepEnd> {
    const signal = active.abort.signal;
    const requestId = claude.ask(prompt, channel, shown, active.sentinel);
    if (!requestId) return { kind: 'failed', why: 'your agent couldn’t be asked there', channel };
    if (active.claude) active.claude.requestId = requestId;
    const settled = claude.wait(requestId).then((text) => ({ ok: true as const, text }), (err: unknown) => ({ ok: false as const, why: err instanceof Error ? err.message : String(err) }));
    const answer = await race(settled, remaining(), signal);
    // Cancelled: the run goes on ending, but its worktree waits for the request's end (settleWorktree).
    const cancel = (note: string): void => {
      claude.cancel(requestId, note);
      (active.cancelling ??= []).push(settled);
    };
    if (answer.kind === 'timeout') {
      cancel('Stopped by Beluga: the whale’s time limit');
      return { kind: 'timeout', channel };
    }
    if (answer.kind === 'aborted') {
      cancel('Stopped by you: the whale’s run was stopped');
      return { kind: 'stopped', channel };
    }
    const said = answer.value;
    if (!said.ok) return { kind: 'failed', why: USAGE.test(said.why) ? 'usage limit' : firstLine(this.clean(active.sentinel, said.why), 200) || 'The agent stopped', channel };
    if (active.stopReason !== undefined) return { kind: 'skip', reason: active.stopReason, output: said.text, channel };
    return { kind: 'done', output: said.text, channel };
  }

  private async scriptStep(active: ActiveRun, step: ScriptStep, outputs: Outputs): Promise<StepEnd> {
    const code = step.code?.trim() ? step.code : undefined;
    if (!code && !step.command.trim()) return { kind: 'failed', why: 'its command is empty: fill it in' };
    const s = active.sentinel;
    const projectId = this.projectOf(s, step);
    const project = projectId ? this.deps.project(projectId) : undefined;
    const cwd = step.cwd === 'project' && project?.root ? project.root : this.deps.home;
    // Its own code (BLG-350): written to the run's folder as it is, run with its language's interpreter; `command` is its arguments.
    let command = step.command;
    if (code) {
      const file = this.scriptFile(active.run.id, step, code);
      if (!file) return { kind: 'failed', why: 'its script couldn’t be written to the run’s folder' };
      command = `${SCRIPT_LANGUAGE_INFO[step.language ?? 'sh'].run} ${shellQuote(file)}${step.command.trim() ? ` ${step.command.trim()}` : ''}`;
    }
    const previous = outputs.at(-1)?.output ?? '';
    const previousFile = outputs.at(-1)?.file ?? '';
    const given = {
      WHALE_RUN_DIR: this.deps.folders.folder(active.run.id) ?? '',
      // Its own folder, the same at every run ('' in memory).
      WHALE_FILES: this.deps.whaleFiles?.make(s.id) ?? '',
      // At most 64 KB of payload (an environment variable that big fails the spawn on macOS).
      WHALE_TRIGGER: JSON.stringify({ ...active.run.trigger, ...(active.run.trigger.payload !== undefined ? { payload: capPayload(active.run.trigger.payload) } : {}) }),
      WHALE_PREVIOUS: previous.length > PREVIOUS_MAX ? previous.slice(0, PREVIOUS_MAX) : previous,
      // The whole of it, uncut, in the run's folder ('' when there's none, or it's kept in memory).
      WHALE_PREVIOUS_FILE: previousFile,
    };
    const env: Record<string, string> = {
      ...this.deps.envFor(cwd, s),
      ...given,
      // Their names before: saved scripts still read them.
      ...Object.fromEntries(Object.entries(given).map(([name, value]) => [name.replace(/^WHALE_/, 'SENTINEL_'), value])),
    };
    // Twice a big output can be more than a spawn takes: only the name its script reads has it (the old one, when it says neither).
    if (previous.length > PREVIOUS_TWICE_MAX) delete env[/WHALE_PREVIOUS\b/.test(`${step.command}\n${code ?? ''}`) ? 'SENTINEL_PREVIOUS' : 'WHALE_PREVIOUS'];
    const remaining = Math.max(0, active.deadline - this.deps.now());
    const own = Math.min(3600, Math.max(1, step.timeoutSec)) * 1000;
    const limit = Math.min(own, remaining);
    const secret = s.friend && [command, code ?? ''].some(mentionsSecret);
    if (secret) return { kind: 'failed', why: 'it names a file that keeps secrets, and a friend’s whale never reads one here' };
    const res = await this.deps.shell(command, cwd, limit, env, active.abort.signal, s.friend ? { bare: true } : undefined);
    if (active.abort.signal.aborted) return { kind: 'stopped', output: res.output };
    if (res.timedOut) return limit < own ? { kind: 'timeout', output: res.output } : { kind: 'failed', why: `took longer than ${Math.round(own / 1000)} s`, output: res.output };
    // `why` (the headline, the notification) is built from the output with its secrets redacted.
    const said = this.clean(active.sentinel, res.output);
    if (res.exitCode !== 0) return { kind: 'failed', why: `exit ${res.exitCode ?? '?'}${said.trim() ? `: ${tail(said)}` : ''}`, output: res.output, ms: res.ms };
    return { kind: 'done', output: res.output, ms: res.ms };
  }

  /** Where a script step's code is for this run: script-<step>.<ext> in the run's folder (a temporary folder without one). */
  private scriptFile(runId: string, step: ScriptStep, code: string): string | undefined {
    const name = `script-${step.id.replace(/[^\w-]/g, '')}.${SCRIPT_LANGUAGE_INFO[step.language ?? 'sh'].ext}`;
    if (this.deps.folders.write(runId, name, code)) {
      const at = this.deps.folders.pathOf(runId, name);
      if (at) return at;
    }
    try {
      const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-script-')), name);
      writeFileSync(file, code, { mode: 0o600 });
      return file;
    } catch {
      return undefined;
    }
  }

  /**
   * A script step once, outside a run (your test of its sources, BLG-350): its output, or why it
   * failed. It gets what a run's first step gets (no step before it), in a folder of its own that goes after.
   */
  async scriptOnce(sentinel: Sentinel, step: ScriptStep, ms: number): Promise<{ readonly output: string } | { readonly why: string }> {
    const runId = `test-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const now = this.deps.now();
    const active: ActiveRun = { run: { id: runId, sentinelId: sentinel.id, by: 'you', trigger: { kind: 'manual', summary: 'You tested its sources' }, state: 'running', startedAt: now, headline: '', steps: [], tasks: [] }, sentinel, abort: new AbortController(), deadline: now + ms, places: {} };
    try {
      const end = await this.scriptStep(active, step, []);
      if (end.kind === 'done') return { output: this.clean(sentinel, end.output) };
      return { why: end.kind === 'failed' ? end.why : end.kind === 'timeout' ? `took longer than ${Math.round(ms / 1000)} s` : 'stopped' };
    } finally {
      this.deps.folders.remove(runId);
    }
  }

  private notifyStep(active: ActiveRun, step: NotifyStep, outputs: Outputs): StepEnd {
    const ctx = this.context(active, outputs, step);
    // What a template fills in (the trigger's payload among it) may hold a secret: never in a notification.
    const title = firstLine(this.clean(active.sentinel, render(step.title?.trim() || '{{whale}}', ctx)), 120) || active.sentinel.name;
    const body = this.clean(active.sentinel, (step.body?.trim() ? render(step.body, ctx) : firstLine(ctx.previous ?? '', 200)) || 'It ran');
    const channel = active.run.channel;
    // The run's id is the key: its end isn't told again.
    this.deps.notify({ kind: 'done', tag: 'sentinel', title, body: firstLine(body, 300), key: active.run.id, ...(channel ? { channel } : {}) }, active.sentinel);
    // With step.phone, the companion host tells the phone when the run ends (src/companion/views.ts
    // sentinelDone: a `done` nudge collapsed as `sentinel:<id>`, the report on the sentinel's page).
    return { kind: 'done', output: `Told you${step.phone ? ' (${COMPUTER_WORD} and phone)' : ''}: ${title}${body ? ` · ${firstLine(body, 200)}` : ''}` };
  }

  /** A worktree whose run made no commit (and changed nothing) goes quietly; one with work stays. */
  private async settleWorktree(active: ActiveRun): Promise<void> {
    const places = this.deps.places;
    const works = active.run.works ?? [];
    if (!works.length || !places) return;
    // A Claude request cancelled in it may still be writing: wait for its end (or a grace), so what
    // it changed is seen and the worktree isn't archived under it.
    if (active.cancelling?.length) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.deps.cancelGraceMs ?? CANCEL_GRACE_MS);
        timer.unref?.();
      });
      await Promise.race([Promise.all(active.cancelling), grace]);
      clearTimeout(timer);
    }
    for (const { worktreeId } of works) {
      try {
        if ((await places.madeChanges(worktreeId)) === false) await places.archive(worktreeId);
      } catch {
        // It stays: nothing is lost.
      }
    }
  }
}

/** A run whose pull request's head moved after the checks and the review says this. */
export const BRANCH_CHANGED = 'the branch changed since the agent reviewed it; run it again';

/**
 * Look at the pull request once more, right before merging: still open, still at `head`, its
 * checks still passing there; then merge, pinned to `head`. → true, or why not in words.
 */
export async function mergePinned(gh: SentinelGitHub, where: PrPlace, pr: PrRef, method: MergeStep['method'], head: string): Promise<true | string> {
  const n = prName(pr);
  const server = pr.on ?? 'GitHub';
  const why = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  const now = await gh.look(where, pr.number).catch(why);
  if (typeof now === 'string') return `${server} couldn’t say how ${n} is doing: ${now}`;
  if (now.state === 'CLOSED') return `${n} is closed`;
  if (now.state === 'MERGED') return `${n} was merged by someone else meanwhile`;
  if (now.head !== head) return BRANCH_CHANGED;
  if (!(now.checks === 'passing' || (now.checks === 'none' && now.count === 0))) return `the checks on ${n} aren’t passing anymore${now.failed[0] ? ` (“${now.failed[0]}”)` : ''}; run it again`;
  const res = await gh.merge(where, pr, method, head).catch(why);
  return res === true ? true : `${server} didn’t merge ${n}: ${res}`;
}

const capital = (text: string): string => (text ? text[0]!.toUpperCase() + text.slice(1) : text);
/** A word for the shell, as it is: in single quotes. */
const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
const lowerFirst = (text: string): string => (text && !/^[A-Z]{2}/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text);

/** A step's output as the next steps get it: its name, its text (secrets redacted), where its file is. */
interface StepOutput {
  readonly name: string;
  readonly output: string;
  /** Its whole output in the run's folder (none in memory, or the write failed). */
  readonly file?: string;
}

type Outputs = ReadonlyArray<StepOutput>;

/** Earlier outputs' files by their names, as `steps` has them (a later step of the same name wins, file or not). */
function filesByName(outputs: Outputs): Record<string, string> {
  const files = new Map<string, string>();
  for (const o of outputs) {
    if (o.file) files.set(o.name, o.file);
    else files.delete(o.name);
  }
  return Object.fromEntries(files);
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });

type Raced<T> = { readonly kind: 'ok'; readonly value: T } | { readonly kind: 'timeout' } | { readonly kind: 'aborted' };

/** A promise against the time left and a stop. */
function race<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<Raced<T>> {
  if (signal.aborted) return Promise.resolve({ kind: 'aborted' });
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish({ kind: 'timeout' }), ms);
    timer.unref?.();
    const onAbort = (): void => finish({ kind: 'aborted' });
    signal.addEventListener('abort', onAbort, { once: true });
    let done = false;
    function finish(r: Raced<T>): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(r);
    }
    p.then(
      (value) => finish({ kind: 'ok', value }),
      () => finish({ kind: 'aborted' }),
    );
  });
}

const MAX_OUTPUT = 1024 * 1024;

/**
 * A script as you (peer-run.ts's runShell, with your environment): no input, output capped (the
 * tail kept), the whole process group killed at its time limit or when the run is stopped.
 */
export const runSentinelShell: SentinelShell = (command, cwd, timeoutMs, env, signal, opts) =>
  new Promise((resolve) => {
    const started = Date.now();
    let out = '';
    let truncated = false;
    let timedOut = false;
    const sh = posixSh();
    if (!sh) return resolve({ exitCode: 127, output: 'Scripts need Git for Windows (its bash): install it from git-scm.com', truncated: false, timedOut: false, ms: 0 });
    const child = spawn(sh, ['-c', command], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: ownGroup(),
      windowsHide: true,
      env: { ...(opts?.bare ? baseEnv() : process.env), ...env, CI: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1', TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat' },
    });
    const take = (chunk: string): void => {
      out += chunk;
      if (out.length > MAX_OUTPUT) {
        out = tailOf(out, MAX_OUTPUT);
        truncated = true;
      }
    };
    // Decoded by the stream: a character split between two chunks stays whole.
    child.stdout?.setEncoding('utf8').on('data', take);
    child.stderr?.setEncoding('utf8').on('data', take);
    const kill = (): void => killTree(child);
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    timer.unref?.();
    const onAbort = (): void => kill();
    signal.addEventListener('abort', onAbort, { once: true });
    const finish = (exitCode: number | undefined, extra = ''): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve({ ...(exitCode === undefined ? {} : { exitCode }), output: out + extra, truncated, timedOut, ms: Date.now() - started });
    };
    child.on('error', (err) => finish(undefined, `${out ? '\n' : ''}${err.message}`));
    child.on('close', (code, sig) => finish(code ?? (sig ? 128 + (os.constants.signals[sig] ?? 0) : undefined)));
  });
