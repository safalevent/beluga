import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { OpenTools } from './tools/service.js';
import { type Socket, connect as netConnect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { currentAsker } from '../core/client-context.js';
import type { Store } from '../core/store.js';
import type { Subscriptions } from '../core/subscriptions.js';
import type { Live } from '../machines/setup.js';
import { askedByOf } from '../shared/asked-by.js';
import { isUnder } from '../shared/path-inside.js';
import type { AgentRef } from '../protocol.js';
import { type AccountSide, type AgentAccounts, type FactoryAgent, FactoryAgent as FactoryAgentName, FactoryInstall, SignInTarget, type FactoryView, type ItemEnding, type ItemPick, PeerId, type QueueItem, QueueLimits, type RanOn, type Runner, RunnerAdd, RunsWith, type TakeOverResult, UPKEEP_DEFAULTS, Upkeep } from '../shared/factory.js';
import { MAIN_SUBSCRIPTION, type SubscriptionRuntime, SUBSCRIPTION_RUNTIMES, hasSubscriptions, stateKey, subscriptionsFor } from '../shared/subscriptions.js';
import { attachGitAs } from '../workspaces/git-as.js';
import { type FactoryExtension, type PickChange, factoriesOf, factoryChanged, memberPolicyOf } from './host.js';
import { FACTORY_GIT, GitIdentity, type GitOwnerBook, credentialEnv, ownerGitEnv } from './git-owner.js';
import type { GitHubSignIn } from './github-sign-in.js';
import type { FactoryHealth, SignInReading } from './health.js';
import type { FactorySetupHere } from './setup-here.js';
import type { FactoryUpdateHere } from './update-here.js';
import type { AtWorkSession } from './at-work.js';
import type { CleanupWorkspaces } from './upkeep-run.js';
import { UpdateStep } from '../shared/factory-update.js';
import { SpendBook, overWords } from './spend.js';
import type { PressurePort } from './pressure.js';
import { FactoryQueue, type Ran } from './queue.js';
import { defaultRunsWith, factoryRunsGate, resolveRunsWith, type RunsWithContext } from './runs-with.js';
import type { ReadyModel } from '../core/sentinel/fallback.js';
import type { ModelChoice } from '../core/sentinel/model.js';
import { teamOf } from './sentinel-rule.js';
import { LOCAL_RUNTIME, parseLocalModel } from '../shared/local-endpoints.js';
import { TurnPicks, changedPick, firstPick, withRunsWith } from './turn-picks.js';
import { type LocalRun, localRunOf } from './local-run.js';
import { addViewVars } from '../core/views/sources.js';
import type { ModelDiscovery } from './model-discovery.js';
import type { EnvWaits } from './env-waits.js';
import type { Workspace } from '../workspaces/types.js';
import { OwnAccounts, type OwnSignInPort } from './own-sign-ins.js';
import { SignInFlow } from './sign-in-flow.js';
import { FACTORY_OWN_ADMINS_ONLY, FactorySignIns, MINE_FROM_YOUR_APP, type SignInAsker, SignInBookFile, assertFactoryOwnBy, factorySubscriptions, memberSubscriptions, signInsOf } from './sign-ins.js';
import { type FinishPort, NOTES_FILE, type NightRun, UnattendedBook, agentOf, takeOverMode } from './unattended.js';

/**
 * Runs With on a factory's daemon (BLG-1564): the sign-ins of its members and its own, its local
 * runners, and what each chat or worktree runs with, put together and attached to the daemon:
 * Subscriptions asks the gate (runs-with.ts) before each run, `factory.signIn.*` and
 * `factory.runners.*` are answered here, and the factory's view says your sign-ins and its runners.
 *
 * The owner of an item is the member who asked for it (its askedBy), until the factory's access
 * book (BLG-1523) says otherwise through `setOwners`. The factory's own work runs on its own.
 */

/** Whether this Beluga is a factory (`beluga factory setup` made its file). */
export const isFactoryHome = (home: string): boolean => existsSync(path.join(home, 'factory', 'factory.json'));

const LABEL: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

/** The factory's own sign-in for one agent, as a runner: its main one first. */
const MAIN_RUNNER = (agent: SubscriptionRuntime): string => stateKey(agent, 'main');

const LocalRunner = z.object({ id: z.string().regex(/^local-[0-9a-f]{8}$/), endpoint: z.string().url().max(400), model: z.string().min(1).max(200) });
const RunnersFile = z.object({ local: z.array(LocalRunner).max(50).catch([]) });
const ChoicesFile = z.object({ items: z.record(z.string().max(200), RunsWith).catch({}) });

/** A small JSON file only the Linux user may read. */
class JsonFile<T> {
  constructor(
    private readonly file: string,
    private readonly schema: z.ZodType<T>,
    private readonly empty: T,
  ) {}

  get(): T {
    try {
      const parsed = this.schema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data : this.empty;
    } catch {
      return this.empty;
    }
  }

  set(value: T): void {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

export interface FactoryRunsDeps {
  readonly store: Store;
  readonly subscriptions: Subscriptions;
  /** Where the factory keeps its files (~/.beluga/factory). */
  readonly dir: string;
  readonly name: () => string;
  /** The provider's own sign-in command for a folder, and a way to run it (sign-in-flow.ts). */
  readonly command: (runtime: SubscriptionRuntime, env: Readonly<Record<string, string>>) => readonly string[] | undefined;
  readonly spawn: (file: string, args: readonly string[], env: Readonly<Record<string, string>>) => Live;
  /** The member asking (a call from their app); undefined: the factory's own terminal. */
  readonly asker?: () => string | undefined;
  readonly now?: () => number;
  /** The agent host: its pump asks the factory's queue (BLG-1567). Undefined: no queue here. */
  readonly host?: FactoryHostSide;
  /** Whether a member is an admin there (the member book, BLG-1522). */
  readonly isAdmin?: (peer: string) => boolean;
  /** Members' git names, emails and GitHub tokens, and the factory's own (BLG-1568), with the credential helper's path. */
  readonly git?: { readonly book: GitOwnerBook; readonly helper: string; readonly github?: GitHubSignIn; readonly changed?: () => void };
  /** Take Over to another agent: the conversation carries to it (core/workspace-controller.ts takeOverWith). */
  readonly workspaces?: {
    takeOverWith(channel: string, agent: AgentRef, from: string): boolean;
    /** The agent, model and effort a conversation runs with from its next run (each unset: the default). */
    setPick?(channel: string, pick: Pick<ItemPick, 'agent' | 'model' | 'effort'>): void;
  };
  /** May a member still write in an item (the access book). Undefined: not known here. */
  /** The member's own work, or work they were let in to. */
  readonly worksIn?: (peer: string, workspaceId: string) => boolean | undefined;
  readonly owners?: (workspaceId: string) => string | undefined;
  readonly privates?: (workspaceId: string) => boolean;
  readonly mayPost?: (peer: string, workspaceId: string) => boolean | undefined;
  /** A project's variables on the factory (project-env.ts, BLG-1574): every run of that project gets them. */
  readonly projectEnv?: (projectId: string) => Readonly<Record<string, string>>;
  /** Members' .env files, asked for before their work starts (env-waits.ts). */
  readonly envWaits?: EnvWaits;
  /** How an unattended run ends: its commit, draft pull request and notes (BLG-1541). */
  readonly finish?: (channel: string) => FinishPort;
  /** The factory's own sign-ins: which account each is, and Sign Out (own-sign-ins.ts). */
  readonly ownSignIn?: OwnSignInPort;
  /** Its model servers, found by themselves on its loopback, and their keys (BLG-1642). */
  readonly discovery?: ModelDiscovery;
  /** Whether a local model's server answers (tests: a stand-in). */
  readonly answers?: (endpoint: string) => Promise<boolean>;
}

/** What the queue needs of the agent host (core/agent-host.ts). */
export interface FactoryHostSide {
  /** Whose MCP servers a run here gets (tools/service.ts). */
  attachTools?(open: ((channel: string, acts: () => string | undefined) => Promise<OpenTools>) | undefined): void;
  attachFactoryQueue(queue: FactoryQueue | undefined): void;
  yieldRun(channel: string, why: string): boolean;
  /** Told whose message is next in a conversation, before anything reads what it runs with. */
  attachTurns?(next: ((channel: string, member: string | undefined, goesOn?: string) => string | undefined) | undefined, ranOn?: (channel: string) => RanOn | undefined): void;
  /** `member`: only theirs. */
  dropWaiting(channel: string, why: string, member?: string): number;
  attachOwnerEnv?(env: ((channel: string) => Readonly<Record<string, string>> | undefined) | undefined): void;
  attachUnattended?(nightOf: ((channel: string, cwd: string | undefined) => NightRun | undefined) | undefined): void;
  attachNoGitHub?(hear: ((channel: string) => void) | undefined): void;
  attachRunNotes?(of: ((channel: string) => string | undefined) | undefined): void;
  /** Which items run on a local model, and where (factory/local-run.ts). */
  attachLocalRuns?(of: ((channel: string) => LocalRun | undefined) | undefined, lookBefore?: (channel: string) => Promise<void>): void;
}

/** What runs-here answers for unattended work and Take Over. */
const NIGHT_METHODS: ReadonlySet<string> = new Set(['factory.unattended.set', 'factory.takeOver', 'factory.item.ending', 'factory.upkeep.set']);

const FIVE_HOURS_MS = 5 * 60 * 60_000;

/** A per-member ceiling of 64 is none. */
const NO_CEILING = 64;

/** Any answer is an answer: only a server that isn't there, or hangs, is down. */
async function endpointAnswers(endpoint: string): Promise<boolean> {
  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(4_000) });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** A model a sentinel names by its agent and name (from your agent, or a step made on your own computer), as the factory runs it for this member. */
function runsWithOf(choice: ModelChoice, owner: string, ctx: RunsWithContext): RunsWith | 'unknown' | undefined {
  const { runtime, model } = choice;
  if (!runtime && !model) return undefined;
  if (runtime === LOCAL_RUNTIME) {
    const locals = ctx.runners.flatMap((r) => (r.kind === 'local' ? [r] : []));
    // As the factory names it, else as a pick of your own computer's list does ("ollama/qwen3").
    const runner = locals.find((r) => r.model === model) ?? locals.find((r) => r.model === parseLocalModel(model)?.model);
    return runner ? { kind: 'local', endpoint: runner.endpoint, model: runner.model } : 'unknown';
  }
  const agent = FactoryAgentName.safeParse(runtime ?? 'claude');
  if (!agent.success) return 'unknown';
  if (agent.data !== 'opencode' && owner && memberSubscriptions(ctx.book, ctx.settings, agent.data, owner).length) return { kind: 'mine', agent: agent.data };
  const own = ctx.runners.find((r) => (r.kind === 'subscription' || r.kind === 'key') && r.agent === agent.data && !(r.kind === 'subscription' && r.signedIn === false));
  return own ? { kind: 'factory', id: own.id } : { kind: 'mine', agent: agent.data };
}

const memberAsking = (): string | undefined => {
  const by = currentAsker();
  return by?.kind === 'member' ? by.id : undefined;
};

export class FactoryRuns implements FactoryExtension {
  readonly signIns: FactorySignIns;
  readonly flow: SignInFlow;
  private readonly runners: JsonFile<z.infer<typeof RunnersFile>>;
  private readonly choices: JsonFile<z.infer<typeof ChoicesFile>>;
  /** Each member's own pick in a chat several write in (BLG-1766). */
  private readonly turns: TurnPicks;
  private owners?: (workspaceId: string) => string | undefined;
  private privates?: (workspaceId: string) => boolean;
  readonly queue?: FactoryQueue;
  /** Which items run unattended, and how each ended (BLG-1541). */
  readonly night: UnattendedBook;
  /** How it looks after itself (BLG-1542). */
  private readonly upkeepFile: JsonFile<Upkeep>;
  /** Its health checks (BLG-1542), once attached. */
  private health?: FactoryHealth;
  /** Set it up from afar (BLG-1557), once attached. */
  private setup?: FactorySetupHere;
  private updater?: FactoryUpdateHere;
  private starter?: (text: string) => Promise<{ readonly topic: string }>;
  /** What each member spent today on the factory's own keys (BLG-1574). */
  readonly spend: SpendBook;
  /** The factory's own accounts, as their CLIs last said. */
  private readonly own: OwnAccounts;

  constructor(private readonly deps: FactoryRunsDeps) {
    const subs = deps.subscriptions;
    this.own = new OwnAccounts(deps.ownSignIn, deps.now);
    this.signIns = new FactorySignIns({ add: (r, n, max, open) => subs.add(r, n, max, open), remove: (r, id) => subs.remove(r, id), settings: () => deps.store.getState().prefs.subscriptions }, new SignInBookFile(deps.dir));
    this.flow = new SignInFlow({ signIns: this.signIns, env: (r, id) => this.envOf(r, id), command: deps.command, spawn: deps.spawn, signedIn: (r, id) => this.signedIn(r, id), name: deps.name, ...(deps.now ? { now: deps.now } : {}) });
    this.runners = new JsonFile(path.join(deps.dir, 'runners.json'), RunnersFile, { local: [] });
    this.choices = new JsonFile(path.join(deps.dir, 'runs-with.json'), ChoicesFile, { items: {} });
    this.turns = new TurnPicks(path.join(deps.dir, 'turn-picks.json'));
    this.night = new UnattendedBook({ dir: deps.dir, ...(deps.now ? { now: deps.now } : {}) });
    this.upkeepFile = new JsonFile(path.join(deps.dir, 'upkeep.json'), Upkeep, UPKEEP_DEFAULTS);
    this.spend = new SpendBook(deps.dir, deps.now);
    if (deps.host) {
      const host = deps.host;
      this.queue = new FactoryQueue({
        name: deps.name(),
        dir: deps.dir,
        ...(deps.now ? { now: deps.now } : {}),
        ownerOf: (channel) => this.turnOf(channel),
        endpointOf: (channel) => this.endpointOf(channel),
        yieldRun: (channel, why) => host.yieldRun(channel, why),
        signInOf: (channel) => this.signInOf(channel),
        gateOf: (channel) => this.deps.envWaits?.why(channel) ?? this.spendWhy(channel),
      });
    }
  }

  /** From now on Subscriptions asks Runs With for every factory item's run. */
  attach(): this {
    this.deps.subscriptions.attachFactory(
      factoryRunsGate({
        itemOf: (channel) => this.itemOf(channel),
        // A chat's own pick of a subscription (a stateKey) is checked against its owner there.
        picked: () => undefined,
        context: () => this.context(),
      }),
    );
    this.deps.host?.attachFactoryQueue(this.queue);
    this.deps.host?.attachTurns?.((channel, member, goesOn) => this.nextTurn(channel, member, goesOn), (channel) => this.ranOn(channel));
    this.deps.host?.attachOwnerEnv?.(this.deps.git || this.deps.projectEnv ? (channel) => this.runEnv(channel) : undefined);
    this.deps.host?.attachRunNotes?.((channel) => [this.deps.envWaits?.note(channel), this.gitNote(channel)].filter(Boolean).join('\n\n') || undefined);
    this.deps.host?.attachNoGitHub?.((channel) => this.neededGitHub(channel));
    this.deps.host?.attachUnattended?.((channel, cwd) => this.nightRun(channel, cwd));
    this.deps.host?.attachLocalRuns?.((channel) => this.localRun(channel), (channel) => this.lookBefore(channel));
    return this;
  }

  /**
   * A run's git as the member whose turn it is: their name on every commit, their GitHub token (else
   * the factory's). The factory's own work: its token only, with the author the computer has.
   */
  gitEnv(channel: string, owner = this.turnOf(channel)): Readonly<Record<string, string>> | undefined {
    const git = this.deps.git;
    if (!git || owner === undefined) return undefined;
    if (owner) return ownerGitEnv(owner, git.book, git.helper).env;
    const token = git.book.token(FACTORY_GIT);
    return token ? credentialEnv(token, git.helper) : undefined;
  }

  /** Beluga's own git in a folder (git-as.ts): as the member asking (their Push button), else as its item's owner. What a sentinel commits, pushes and merges is the sentinel's, whoever wrote in its chat last. */
  gitAs(cwd: string): Readonly<Record<string, string>> | undefined {
    const git = this.deps.git;
    const ws = this.deps.store.getState().projects.flatMap((p) => p.workspaces).filter((w) => w.kind !== 'main' && isUnder(w.path, cwd)).sort((a, b) => b.path.length - a.path.length)[0];
    if (!git || !ws) return undefined;
    const asker = (this.deps.asker ?? memberAsking)();
    return asker && !teamOf(asker) ? ownerGitEnv(asker, git.book, git.helper).env : this.sentinelMade(ws.id) ? this.gitEnv(`ws:${ws.id}`, this.ownerOf(`ws:${ws.id}`)) : this.gitEnv(`ws:${ws.id}`);
  }

  /** Members whose work was refused by GitHub for want of a sign-in, until they have one. */
  private readonly needGitHub = new Set<string>();
  private readonly gitNoted = new Set<string>();

  private neededGitHub(channel: string): void {
    const owner = this.turnOf(channel);
    if (!owner || !this.deps.git || this.deps.git.book.hasToken(owner) || this.needGitHub.has(owner)) return;
    this.needGitHub.add(owner);
    this.deps.git.changed?.();
  }

  /** What the git of the member whose turn it is lacks here, told to the agent once in each chat. */
  private gitNote(channel: string): string | undefined {
    const git = this.deps.git;
    const owner = this.turnOf(channel);
    const noted = `${channel} ${owner}`;
    if (!git || !owner || !channel.startsWith('ws:') || this.gitNoted.has(noted)) return undefined;
    const name = !git.book.identity(owner);
    const token = !git.book.hasToken(owner) && !git.book.hasToken(FACTORY_GIT);
    if (!name && !token) return undefined;
    this.gitNoted.add(noted);
    const where = `Settings › Devices › ${this.deps.name()} › My Accounts There`;
    return [
      name ? `[Beluga: the member this turn works for has no commit name on this factory yet, so git commit may say “Author identity unknown”. Their Beluga asks them for it, or they set it in ${where}; it counts from the next message. Never make up an author or take one from the git log.]` : '',
      token ? `[Beluga: the member this turn works for is not signed in to GitHub on this factory, so git push and gh do not work here. Use user_computer with push_branch (their computer pushes it), or they sign in at ${where}.]` : '',
    ].filter(Boolean).join('\n');
  }

  /** A run's environment there: its project's variables (BLG-1574), then its owner's git (git wins). */
  runEnv(channel: string): Readonly<Record<string, string>> | undefined {
    const id = channel.startsWith('ws:') ? channel.slice(3) : undefined;
    const project = id ? this.deps.store.getState().projects.find((p) => p.workspaces.some((w) => w.id === id)) : undefined;
    const vars = project ? this.deps.projectEnv?.(project.id) : undefined;
    const git = this.gitEnv(channel);
    return vars || git ? { ...vars, ...git } : undefined;
  }

  /** A member removed (the member book): their git token and identity go at once, and their agent sign-ins are signed out. */
  async forgetMember(peer: string): Promise<void> {
    this.deps.git?.book.forget(peer);
    // Chats on their turn go back to their owner's pick first.
    for (const id of this.turns.heldBy(peer)) this.nextTurn(`ws:${id}`, this.ownerOf(`ws:${id}`));
    this.turns.forget(peer);
    for (const agent of ['claude', 'codex'] as const) await this.flow.remove(peer, agent).catch(() => undefined);
  }

  /**
   * A member left or was removed (BLG-1542): their GitHub token and sign-ins go at once, and their
   * work waiting in the queue is taken out (their items already went to an admin: access.ts handOver).
   */
  async memberRemoved(peer: string): Promise<void> {
    await this.forgetMember(peer);
    // What of theirs runs now stops at the end of its step, never in the middle (BLG-1574).
    const why = 'Its owner left the factory';
    for (const r of this.queue?.runs().running ?? []) {
      if (r.owner !== peer) continue;
      this.deps.host?.yieldRun(r.key, `${why}: this run stops here`);
      this.deps.host?.dropWaiting(r.key, why, peer);
    }
    for (const w of this.queue?.line() ?? []) {
      if (w.owner !== peer) continue;
      this.deps.host?.dropWaiting(w.key, 'Its owner left the factory', peer);
      this.queue?.leave(w.key);
    }
  }

  /** How it looks after itself (admins). */
  upkeep(): Upkeep {
    return this.upkeepFile.get();
  }

  /** A new chat here with a member's first message, as them (BLG-1682), now attached (startFactoryRuns). */
  attachStart(starter: ((text: string) => Promise<{ readonly topic: string }>) | undefined): void {
    this.starter = starter;
  }

  /** An admin's update from the app (BLG-1651), now attached (startFactoryRuns). */
  attachUpdate(updater: FactoryUpdateHere | undefined): void {
    this.updater = updater;
  }

  /** Set Up from afar, now attached (startFactoryRuns). */
  attachSetup(setup: FactorySetupHere | undefined): void {
    this.setup = setup;
  }

  /** Its health checks, now attached (startFactoryRuns). */
  attachHealth(health: FactoryHealth | undefined): void {
    this.health?.stop();
    this.health = health;
  }

  /** The sign-ins on the factory, as health checks them: whose each is, signed in or at its limit. */
  signInReadings(): SignInReading[] {
    const st = this.deps.store.getState();
    const book = this.signIns.book();
    return SUBSCRIPTION_RUNTIMES.flatMap((agent) =>
      subscriptionsFor(st.prefs.subscriptions, agent).map((s) => {
        const key = stateKey(agent, s.id);
        const kept = st.subscriptionState[key];
        return { key, owner: book[key] ?? '', label: `${LABEL[agent]} (${s.name})`, ...(kept?.signedIn !== undefined ? { signedIn: kept.signedIn } : {}), ...(kept?.limitedUntil !== undefined ? { limitedUntil: kept.limitedUntil } : {}) };
      }),
    );
  }

  /** The local model servers work runs on now (its runners, and items' own local picks). */
  endpointsInUse(): string[] {
    const own = this.runners.get().local.map((r) => r.endpoint);
    const picked = Object.values(this.choices.get().items).flatMap((r) => (r.kind === 'local' ? [r.endpoint] : []));
    return [...new Set([...own, ...picked].map((e) => this.deps.discovery?.through(e) ?? e))];
  }

  /** Whether a conversation's work runs on one of the factory's own API keys (only those are counted in money). */
  onKey(channel: string): boolean {
    const it = this.itemOf(channel);
    if (it?.runsWith.kind !== 'factory') return false;
    const id = it.runsWith.id;
    // A key runner's id is key-…; the runner list says so too once keys are added there.
    return /^key-[0-9a-f]{8}$/.test(id) || this.runnerList().some((r) => r.id === id && r.kind === 'key');
  }

  /** Why its next run waits for the spend limit (undefined: it doesn't). */
  spendWhy(channel: string): string | undefined {
    const limit = this.upkeep().spendPerDay;
    if (limit === undefined || !this.onKey(channel)) return undefined;
    const owner = this.payerOf(channel);
    return owner && this.spend.over(owner, limit) ? overWords(this.deps.name(), limit) : undefined;
  }

  /**
   * A run reported more usage in money: counted for whose turn it is when it runs on the factory's key. Past
   * the limit, the run is asked to stop at the end of its step, and waits until tomorrow (the gate).
   */
  usage(channel: string, cost: number): void {
    if (cost <= 0 || !this.onKey(channel)) return;
    const owner = this.payerOf(channel);
    if (!owner) return;
    const limit = this.upkeep().spendPerDay;
    const wasOver = this.spend.over(owner, limit);
    if (this.spend.add(owner, cost, limit) && !wasOver && limit !== undefined) this.deps.host?.yieldRun(channel, overWords(this.deps.name(), limit).replace(/^Waiting: /, ''));
  }

  /** The sign-in a conversation's work runs on (a stateKey), for a sign-in's hold. */
  private signInOf(channel: string): string | undefined {
    const it = this.itemOf(channel);
    if (!it) return undefined;
    if (it.runsWith.kind === 'factory') return it.runsWith.id.includes(':') ? it.runsWith.id : undefined;
    if (it.runsWith.kind !== 'mine') return undefined;
    const agent = it.runsWith.agent;
    return Object.entries(this.signIns.book()).find(([key, peer]) => peer === it.owner && key.startsWith(`${agent}:`))?.[0];
  }

  /** The machine read every few seconds: the queue's limits move by themselves. */
  watch(port: PressurePort, everyMs?: number): this {
    this.queue?.watch(port, everyMs);
    return this;
  }

  stop(): void {
    this.deps.subscriptions.attachFactory(undefined);
    this.deps.host?.attachFactoryQueue(undefined);
    this.deps.host?.attachTurns?.(undefined);
    this.deps.host?.attachOwnerEnv?.(undefined);
    this.deps.host?.attachRunNotes?.(undefined);
    this.deps.host?.attachUnattended?.(undefined);
    this.deps.host?.attachLocalRuns?.(undefined);
    this.deps.git?.github?.stop();
    this.deps.discovery?.stop();
    this.health?.stop();
    this.queue?.stop();
    this.flow.stop();
  }

  /** The factory's access book (BLG-1523) says which items are Private: others see them as Private work. */
  setPrivate(privates: ((workspaceId: string) => boolean) | undefined): void {
    this.privates = privates;
  }

  /** The factory's access book (BLG-1523) says whose each item is. */
  setOwners(owners: ((workspaceId: string) => string | undefined) | undefined): void {
    this.owners = owners;
  }

  /** What an item runs with from its next run (undefined: its owner's default). */
  setRunsWith(workspaceId: string, runsWith: RunsWith | undefined): void {
    const { [workspaceId]: _had, ...rest } = this.choices.get().items;
    this.choices.set({ items: runsWith ? { ...rest, [workspaceId]: RunsWith.parse(runsWith) } : rest });
  }

  /** FactoryExtension: what new work picked to run with, kept from its start. */
  keepRunsWith(key: string, runsWith: RunsWith): void {
    this.setRunsWith(key, runsWith);
  }

  /** FactoryExtension: the agents this member's own work here can run on now. */
  memberAgents(peer: string): readonly string[] {
    const { kept, book, settings } = this.context();
    return SUBSCRIPTION_RUNTIMES.filter((agent) => memberSubscriptions(book, settings, agent, peer).some((s) => kept[stateKey(agent, s.id)]?.signedIn !== false));
  }

  /** FactoryExtension: what is used of the five-hour window this member's own work with that agent runs in. A window that ended says nothing of the one now. */
  memberPlan(peer: string, agent: string): number | undefined {
    if (!hasSubscriptions(agent)) return undefined;
    const { kept, book, settings, now } = this.context();
    const states = memberSubscriptions(book, settings, agent, peer).map((s) => kept[stateKey(agent, s.id)]);
    const usage = states.find((s) => s?.signedIn !== false)?.usage;
    const five = usage?.fiveHour;
    if (!five || now - usage.updatedAt > FIVE_HOURS_MS || (five.resetsAt !== undefined && five.resetsAt <= now)) return undefined;
    return five.pct;
  }

  /** FactoryExtension: one answer with no tools on this member's own sign-in, the first that can now. */
  async answerAs(peer: string, ask: { readonly system: string; readonly prompt: string; readonly signal: AbortSignal }): Promise<string> {
    const { runtimeFor } = await import('../agent/runtime/registry.js');
    const { kept, book, settings, now } = this.context();
    const subs = this.deps.subscriptions;
    for (const agent of SUBSCRIPTION_RUNTIMES) {
      const own = memberSubscriptions(book, settings, agent, peer).find((s) => {
        const state = kept[stateKey(agent, s.id)];
        return state?.signedIn !== false && (state?.limitedUntil ?? 0) <= now;
      });
      const runtime = own && runtimeFor(agent);
      if (!runtime) continue;
      const done = subs.use(agent, own.id, 'call');
      try {
        return await runtime.complete({ prompt: ask.prompt, system: ask.system, cwd: os.tmpdir(), maxTurns: 1, signal: ask.signal, severalSignIns: () => true, ...(own.id === MAIN_SUBSCRIPTION ? {} : { signInEnv: () => subs.env(agent, own.id) }) });
      } finally {
        done();
      }
    }
    throw new Error('They have no sign-in of their own here');
  }

  /** FactoryExtension: the member's own GitHub token, never the factory's. */
  ownGitHub(peer: string): string | undefined {
    return this.deps.git?.book.token(peer);
  }

  pickedFor(key: string): RunsWith | undefined {
    return this.chosen(key);
  }

  gitEnvOf(owner: string): Readonly<Record<string, string>> {
    const git = this.deps.git;
    if (!git) return {};
    if (owner) return ownerGitEnv(owner, git.book, git.helper).env;
    const token = git.book.token(FACTORY_GIT);
    return token ? credentialEnv(token, git.helper) : {};
  }

  /**
   * A sentinel's model for its owner's next step (docs/factory.md, Sentinels): the step's own choice,
   * else the one picked with the sentinel, else its owner's default. Looked at now, so one that is down,
   * signed out or at its limit gives way to the step's next choice rather than waiting in line all
   * night. Resolved for the owner: another member's sign-in is never a choice (resolveRunsWith).
   */
  async sentinelModel(owner: string, sentinelId: string, choice: ModelChoice, payer = owner): Promise<ReadyModel> {
    await this.deps.discovery?.refresh();
    const ctx = this.context();
    const place = this.deps.name();
    const asked = choice.runsWith ?? runsWithOf(choice, owner, ctx) ?? this.choices.get().items[`sentinel:${sentinelId}`];
    if (asked === 'unknown') return { label: choice.model ?? choice.runtime ?? 'Its model', why: choice.runtime === LOCAL_RUNTIME ? `${place} has no local model called ${choice.model ?? ''}` : `${place} runs Claude, Codex, OpenCode and its local models only` };
    // On the factory's accounts (Sentinel.team), "Your Claude" is the factory's own.
    const theirs = !owner && asked?.kind === 'mine' ? asked.agent : undefined;
    const own = theirs && ctx.runners.find((r) => (r.kind === 'subscription' || r.kind === 'key') && r.agent === theirs);
    if (theirs && !own) return { label: `${place}’s ${LABEL[theirs]}`, why: `${place} has no ${LABEL[theirs]} of its own: an admin signs one in, or pick a local model` };
    const picked = own ? ({ kind: 'factory', id: own.id } as const) : asked ? (this.deps.discovery?.routed(asked) ?? asked) : defaultRunsWith(owner, ctx);
    if (!picked) return { label: 'No model', why: `${place} has nothing to run it with: sign in there, or add a local model` };
    const runner = picked.kind === 'factory' ? ctx.runners.find((r) => r.id === picked.id) : undefined;
    const agent = runner?.kind === 'subscription' || runner?.kind === 'key' ? runner.agent : agentOf(picked);
    const local = picked.kind === 'local' ? picked : runner?.kind === 'local' ? runner : undefined;
    const model = !local && choice.model ? ` · ${choice.model}` : '';
    const label = local ? `${local.model} on ${place}` : picked.kind === 'mine' ? `Your ${LABEL[agent]}${model}` : `${runner?.label ?? 'The factory’s own'}${model}`;
    try {
      if (local) {
        localRunOf(picked, ctx.runners, place, this.deps.discovery ? (e) => this.deps.discovery!.keyFor(e) : undefined);
        if (!(await (this.deps.answers ?? endpointAnswers)(local.endpoint))) return { label, why: `Its server on ${place} doesn’t answer` };
        return { label, use: (id) => this.stepOn(id, picked) };
      }
      const resolved = resolveRunsWith({ owner, runsWith: picked }, ctx);
      if (resolved.kind === 'wait') return { label, why: resolved.why };
    } catch (err) {
      return { label, why: err instanceof Error ? err.message : String(err) };
    }
    const limit = this.upkeep().spendPerDay;
    if (runner?.kind === 'key' && payer && this.spend.over(payer, limit)) return { label, why: overWords(place, limit!).replace(/^Waiting: /, '') };
    return { label, agent: { runtime: agent, label: LABEL[agent], ...(choice.model ? { model: choice.model } : {}) }, use: (id) => this.stepOn(id, picked) };
  }

  /** Whose a conversation is (a member's peer id); '' the factory's own; undefined: not a factory item. */
  ownerOf(channel: string): string | undefined {
    if (!channel.startsWith('ws:')) return undefined;
    const id = channel.slice(3);
    const ws = this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
    if (!ws) return undefined;
    const said = (this.owners ?? this.deps.owners)?.(id);
    if (said !== undefined) return said;
    const by = askedByOf(ws.askedBy);
    // A sentinel on the factory's accounts is no member: its work is the factory's own.
    return by?.kind === 'member' && !teamOf(by.id) ? by.id : '';
  }

  // ---- whose turn it is, and each member's own pick (BLG-1766)

  /** Whose turn it is in a conversation, or was last: what it runs with is theirs. Undefined: not a factory item. */
  turnOf(channel: string): string | undefined {
    const owner = this.ownerOf(channel);
    return owner === undefined ? undefined : this.turns.by(channel.slice(3), owner);
  }

  /**
   * The next run here answers a message of `member` (undefined: no member wrote it, such as a thread
   * that reports back or a run that goes on after a limit: it stays with `goesOn`, whose run was last, while they may still write here). Their
   * pick goes on the conversation, and the pick it held is put away for whose it is. → whose turn it is now.
   */
  nextTurn(channel: string, member: string | undefined, goesOn?: string): string | undefined {
    const owner = this.ownerOf(channel);
    if (owner === undefined) return undefined;
    const id = channel.slice(3);
    const now = this.turns.by(id, owner);
    const last = goesOn ?? now;
    // A sentinel's next step is the sentinel's, whoever wrote in its chat since: never on their account.
    const its = member === undefined && this.sentinelMade(id);
    const next = its ? owner : member ?? (last === owner || this.deps.mayPost?.(last, id) !== false ? last : owner);
    if (next === now) return now;
    const pick = this.pickOf(channel, next);
    this.turns.hand(id, now, this.pickNow(channel), next);
    this.setRunsWith(id, pick.runsWith);
    this.deps.workspaces?.setPick?.(channel, pick);
    return next;
  }

  private askerOfItem(id: string): ReturnType<typeof askedByOf> {
    return askedByOf(this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id)?.askedBy);
  }

  private sentinelMade(id: string): boolean {
    return this.askerOfItem(id)?.sentinel === true;
  }

  /** Whose daily limit on the factory's key a run counts to: whose turn it is; an unlocked sentinel's, its owner's. */
  private payerOf(channel: string): string | undefined {
    return this.turnOf(channel) || teamOf(this.askerOfItem(channel.slice(3))?.id)?.owner;
  }

  /** A sentinel's step goes on in its chat with the model it picked: its turn, on its accounts. */
  private stepOn(id: string, picked: RunsWith): void {
    const channel = `ws:${id}`;
    if (this.ownerOf(channel) !== undefined) this.nextTurn(channel, undefined);
    this.setRunsWith(id, picked);
  }

  /** What `member`'s messages in a conversation run with: the chat's now when it's their turn, else what waits for it. */
  pickOf(channel: string, member: string, ctx = this.context(), now = this.pickNow(channel, ctx)): ItemPick {
    const id = channel.slice(3);
    if (this.turnOf(channel) === member) return now;
    const kept = this.turns.waiting(id, member);
    if (kept) return kept;
    // The factory's own work has no sign-ins of its own to look for.
    return firstPick(now, member ? signInsOf(ctx.book, ctx.settings, member) : [], defaultRunsWith(member, ctx));
  }

  /** What the run here now is on, as the chat says it with the answer. */
  private ranOn(channel: string): RanOn | undefined {
    const by = this.turnOf(channel);
    if (by === undefined) return undefined;
    const { runsWith, model } = this.pickNow(channel);
    const runner = runsWith?.kind === 'factory' ? this.runnerList().find((r) => r.id === runsWith.id) : runsWith;
    if (runner?.kind === 'local') return { by, account: 'local', model: runner.model };
    return { by, account: runsWith?.kind === 'mine' ? 'mine' : 'factory', ...(model ? { model } : {}) };
  }

  /** The pick on the conversation now. */
  private pickNow(channel: string, ctx?: RunsWithContext): ItemPick {
    const ws = this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === channel.slice(3));
    const runsWith = this.itemOf(channel, ctx)?.runsWith;
    return { ...(runsWith ? { runsWith } : {}), ...(ws?.agent ? { agent: ws.agent } : {}), ...(ws?.model ? { model: ws.model } : {}), ...(ws?.effort !== undefined ? { effort: ws.effort } : {}) };
  }

  /** FactoryExtension: the asking member's own model, agent or effort, kept for their next turn. False: it's their turn, so the chat's own changes. */
  pickFor(channel: string, change: PickChange): boolean {
    const peer = (this.deps.asker ?? memberAsking)();
    const turn = this.turnOf(channel);
    if (peer === undefined || turn === undefined || turn === peer) return false;
    this.turns.keep(channel.slice(3), peer, changedPick(this.pickOf(channel, peer), change));
    return true;
  }

  /** The factory's own ways to run work: its sign-ins (never a member's) and its local models. */
  runnerList(): Runner[] {
    const { prefs, subscriptionState } = this.deps.store.getState();
    const subs = SUBSCRIPTION_RUNTIMES.flatMap((agent) =>
      factorySubscriptions(this.signIns.book(), prefs.subscriptions, agent).map((s): Runner => {
        const id = stateKey(agent, s.id);
        const signedIn = subscriptionState[id]?.signedIn;
        const account = signedIn === false ? undefined : this.own.shown(id, agent, () => this.envOf(agent, s.id));
        return { id, kind: 'subscription', agent, label: s.id === 'main' ? `The factory’s ${LABEL[agent]}` : `The factory’s ${LABEL[agent]} (${s.name})`.slice(0, 120), ...(signedIn !== undefined ? { signedIn } : {}), ...(account ? { account } : {}) };
      }),
    );
    const discovery = this.deps.discovery;
    const local = this.runners.get().local.map(({ id, endpoint: saved, model }): Runner => {
      // On a connected Lucebox, one saved at its engine's port runs through its gateway (BLG-1731).
      const endpoint = discovery?.through(saved) ?? saved;
      const now = discovery?.runsInstead(endpoint, model);
      return { id, kind: 'local', endpoint, model, label: `${model} on this factory`.slice(0, 120), ...(now ? { instead: now } : {}), ...discovery?.onLucebox({ endpoint, model }) };
    });
    // Found by themselves (BLG-1642): one an admin added by hand already stays as it is.
    const added = new Set(local.map((r) => (r.kind === 'local' ? `${r.endpoint.replace(/\/+$/, '')} ${r.model}` : '')));
    const found = (this.deps.discovery?.runners(this.deps.name()) ?? []).filter((r) => r.kind === 'local' && !added.has(`${r.endpoint} ${r.model}`));
    const github: Runner[] = this.deps.git?.book.hasToken(FACTORY_GIT) ? [{ id: 'github', kind: 'github', label: 'The factory’s GitHub' }] : [];
    return [...subs, ...local, ...found, ...github];
  }

  // ---- FactoryExtension

  /** A member's tunnel to a runner port (BLG-1643): a keyed one through the proxy that adds its key here. */
  memberModelConnect(port: number): Socket {
    return this.deps.discovery ? this.deps.discovery.memberConnect(port) : netConnect(port, '127.0.0.1');
  }

  handles(method: string): boolean {
    return method.startsWith('factory.signIn.') || (Boolean(this.deps.git) && (method.startsWith('factory.github.') || method === 'factory.git.identity')) || method.startsWith('factory.runners.') || (Boolean(this.queue) && method.startsWith('factory.queue.')) || NIGHT_METHODS.has(method) || (Boolean(this.setup) && method.startsWith('factory.setup.')) || (Boolean(this.updater) && method === 'factory.update') || (Boolean(this.starter) && method === 'factory.startChat');
  }

  async call(method: string, args: readonly unknown[]): Promise<unknown> {
    const peer = (this.deps.asker ?? memberAsking)();
    const [, a, b] = args;
    switch (method) {
      // BLG-1646: every sign-in names whose account it is; the factory's own only by an admin.
      case 'factory.signIn.start':
        return this.flow.start(this.asking(peer), a as FactoryAgent, SignInTarget.optional().parse(b), args[3] === undefined ? undefined : String(args[3]));
      case 'factory.signIn.paste':
        return this.flow.paste(this.asking(peer), a as FactoryAgent, String(b), SignInTarget.optional().parse(args[3]));
      case 'factory.signIn.remove':
        return SignInTarget.optional().parse(b) === 'factory' ? this.signOutFactoryOwn(peer, a as FactoryAgent) : this.flow.remove(this.member(peer), a as FactoryAgent);
      case 'factory.runners.add':
        this.adminOnly(peer);
        return this.addRunner(RunnerAdd.parse(a));
      case 'factory.runners.remove':
        this.adminOnly(peer);
        return this.removeRunner(String(a));
      case 'factory.github.signIn':
        return this.github().start(this.member(peer));
      case 'factory.github.signOut':
        return this.github().signOut(this.member(peer));
      case 'factory.git.identity':
        return this.deps.git!.book.setIdentity(this.member(peer), GitIdentity.parse(a));
      case 'factory.queue.list':
        return this.queueItems(peer);
      case 'factory.queue.move':
        if (!this.queue!.move(String(a), Number(b))) throw new Error('That isn’t waiting any more.');
        return this.queueItems(peer);
      case 'factory.queue.cancel':
        return this.cancel(peer, String(a));
      case 'factory.queue.limits':
        return this.setLimits(QueueLimits.parse(a));
      case 'factory.unattended.set': {
        const { on, draftPr } = b as { readonly on: boolean; readonly draftPr?: boolean };
        return this.night.set(this.item(a), on, draftPr);
      }
      case 'factory.takeOver':
        return this.takeOver(this.item(a), RunsWith.parse(b));
      case 'factory.item.ending':
        return this.night.endOf(this.item(a)) ?? null;
      case 'factory.upkeep.set':
        return this.upkeepFile.set(Upkeep.parse(a));
      case 'factory.startChat':
        return this.starter!(z.string().trim().min(1).max(20_000).parse(a));
      case 'factory.update':
        return this.updater!.step(UpdateStep.parse(a ?? { kind: 'stable' }));
      case 'factory.setup.status':
        return this.setup!.status();
      case 'factory.setup.install':
        return this.setup!.install(FactoryInstall.parse(a));
      case 'factory.setup.addProject':
        return this.setup!.addProject(String(a));
      case 'factory.setup.importEnv':
        return this.setup!.importEnv(String(a), String(b));
      case 'factory.setup.setVariable':
        return this.setup!.setVariable(String(a), String(b), String(args[3] ?? ''));
      default:
        throw new Error('Factories aren’t ready in this version of Beluga yet.');
    }
  }

  private gitView(peer: string): NonNullable<FactoryView['you']['git']> {
    const { book } = this.deps.git!;
    const github = book.hasToken(peer);
    if (github) this.needGitHub.delete(peer);
    return { ...book.identity(peer), github, ...(this.needGitHub.has(peer) ? { needed: true } : {}) };
  }

  /** The factory's view with your sign-ins there and its runners. */
  view(v: FactoryView): FactoryView {
    const peer = (this.deps.asker ?? memberAsking)();
    const settings = this.deps.store.getState().prefs.subscriptions;
    const q = this.queue;
    // Each item asks for it several times: read once for the whole view.
    const ctx = this.context();
    const items = v.items?.map((it) => this.withNight(it, peer, ctx));
    return {
      ...v,
      you: { ...v.you, signIns: peer ? signInsOf(this.signIns.book(), settings, peer) : [], ...(peer ? { accounts: this.accountsFor(peer) } : {}), ...(peer && this.deps.git ? { git: this.gitView(peer) } : {}) },
      ...(items ? { items } : {}),
      ...(this.health?.report() ? { health: (({ level, line, at }) => ({ level, line: line.slice(0, 400), at }))(this.health.report()!) } : {}),
      ...(peer === undefined || this.deps.isAdmin?.(peer) ? { upkeep: this.upkeep() } : {}),
      // Its model servers, and which need a key (never the key): its admins only.
      ...((peer === undefined || this.deps.isAdmin?.(peer)) && this.deps.discovery ? { modelServers: [...this.deps.discovery.servers()] } : {}),
      // Whose account the factory's own sign-ins are: its admins only.
      runners: peer === undefined || this.deps.isAdmin?.(peer) ? this.runnerList() : this.runnerList().map((r) => (r.kind === 'subscription' ? (({ account: _account, ...rest }) => rest)(r) : r)),
      ...(q ? { members: withCounts(v.members, q.countsBy()) } : {}),
      ...(q ? { queue: this.queueItems(peer), limits: { running: q.limits().running, perMember: q.limits().perMember ?? NO_CEILING, mode: q.gates().computer.pinned !== undefined ? 'pinned' : q.gates().computer.ceiling !== undefined ? 'ceiling' : 'auto' } } : {}),
    };
  }

  /**
   * The queue as members see it: what runs, what waits (in the order it goes, with its place), and what
   * finished in the last day; each with its owner and Runs With. Another member's Private item is
   * Private work, with its owner and nothing else. The factory's own work has no member owner: not listed.
   */
  queueItems(peer: string | undefined): QueueItem[] {
    const q = this.queue;
    if (!q) return [];
    const { running, ended } = q.runs();
    const item = (r: Ran, state: QueueItem['state'], position: number): QueueItem[] => {
      const it = this.itemOf(r.key);
      if (!it || !PeerId.safeParse(it.owner).success) return [];
      const id = r.key.startsWith('ws:') ? r.key.slice(3) : r.key;
      const ws = this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
      const hidden = Boolean((this.privates ?? this.deps.privates)?.(id)) && peer !== undefined && peer !== this.ownerOf(r.key) && this.deps.mayPost?.(peer, id) !== true && !this.deps.isAdmin?.(peer);
      // An unattended item that ended: Done, Stuck or Waiting for you, with why (BLG-1541).
      const end = state === 'done' ? this.night.endOf(id) : undefined;
      const ended = end && end.at >= r.at ? end : undefined;
      const unattended = this.night.isOn(id);
      const why = state === 'queued' ? q.whyWaits(r.key)?.replace(/^Waiting: /, '').slice(0, 400) : ended?.why;
      return [
        {
          id: r.key.slice(0, 64),
          what: (hidden ? 'Private work' : ws?.name || 'Chat').slice(0, 400),
          owner: it.owner,
          runsWith: it.runsWith,
          state: ended?.state ?? state,
          position,
          at: Math.round(r.at),
          ...(why && !hidden ? { why } : {}),
          ...(unattended ? { unattended } : {}),
          ...(ended?.pr && !hidden ? { pr: ended.pr } : {}),
        },
      ];
    };
    return [...running.flatMap((r) => item(r, 'running', 0)), ...q.line().flatMap((w, i) => item(w, 'queued', i + 1)), ...ended.flatMap((r) => item(r, 'done', 0))];
  }

  // ---- unattended work and Take Over (BLG-1541)

  /** An item's run when it runs unattended: in its worktree, asking nobody. */
  nightRun(channel: string, cwd: string | undefined): NightRun | undefined {
    if (!channel.startsWith('ws:')) return undefined;
    const id = channel.slice(3);
    const ws = this.workspace(id);
    if (!ws || !this.night.isOn(id, ws.startedByAgent ? 'plan' : 'person')) return undefined;
    const worktree = cwd ?? ws.path;
    if (!worktree) return undefined;
    return this.night.run(id, { worktree, title: ws.name, ...(ws.base ? { defaultBranch: ws.base } : {}) }, this.deps.finish?.(channel));
  }

  /**
   * Continue an item here with another Runs With, keeping its conversation: the same agent resumes
   * its session as it is; another agent gets the recent conversation with the next message. It is
   * attended from now on, and how it ended last is cleared.
   */
  takeOver(id: string, to: RunsWith): TakeOverResult {
    const channel = `ws:${id}`;
    const peer = (this.deps.asker ?? memberAsking)();
    const turn = this.turnOf(channel);
    // It's another member's turn: this is the asker's own pick, for their next message (BLG-1766).
    if (peer !== undefined && turn !== undefined && turn !== peer) {
      const was = this.pickOf(channel, peer);
      this.turns.keep(id, peer, withRunsWith(was, to));
      return { mode: takeOverMode(was.runsWith ?? to, to), runsWith: to };
    }
    const from = this.itemOf(channel)?.runsWith ?? to;
    const mode = takeOverMode(from, to);
    if (mode === 'fork') {
      const agent = agentOf(to);
      this.deps.workspaces?.takeOverWith(channel, { runtime: agent, label: LABEL[agent] }, `${LABEL[agentOf(from)]} on ${this.deps.name()}`);
    }
    this.setRunsWith(id, to);
    // Unattended is the owner's word on it, and theirs who were let in: not anyone's who may write here.
    if (peer === undefined || peer === this.ownerOf(channel) || this.deps.isAdmin?.(peer) || this.deps.worksIn?.(peer, id)) this.night.takenOver(id);
    return { mode, runsWith: to };
  }

  /** An item as members see it: what it runs with, whether it runs unattended, and how it ended last. */
  private withNight(it: FactoryView['items'][number], peer: string | undefined, ctx: RunsWithContext): FactoryView['items'][number] {
    if (it.item.kind !== 'worktree' && it.item.kind !== 'chat') return it;
    const runsWith = this.chosen(it.item.id);
    const end = this.night.endOf(it.item.id);
    const on = this.night.isOn(it.item.id);
    const channel = `ws:${it.item.id}`;
    const by = this.turnOf(channel);
    const now = by === undefined ? undefined : this.pickNow(channel, ctx);
    const whose = by === undefined ? {} : { ...(PeerId.safeParse(by).success ? { by } : {}), ...(peer ? { yours: this.pickOf(channel, peer, ctx, now) } : {}), owners: this.pickOf(channel, this.ownerOf(channel)!, ctx, now) };
    return { ...it, ...(runsWith ? { runsWith } : {}), ...whose, ...(on ? { unattended: true } : {}), ...(this.night.draftPr(it.item.id) ? { draftPr: true } : {}), ...(end ? { ended: { state: end.state, ...(end.why ? { why: end.why } : {}), ...(end.pr ? { pr: end.pr } : {}) } } : {}) };
  }

  /** How an unattended item ended (undefined: it hasn't). */
  endingOf(id: string): ItemEnding | undefined {
    return this.night.endOf(id);
  }

  // ---- inside

  private workspace(id: string): { readonly name: string; readonly path?: string; readonly base?: string; readonly startedByAgent?: unknown } | undefined {
    return this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id) as { readonly name: string; readonly path?: string; readonly base?: string; readonly startedByAgent?: unknown } | undefined;
  }

  /** A workspace id on this factory, or why not. */
  private item(raw: unknown): string {
    const id = String(raw);
    if (!this.workspace(id)) throw new Error('That isn’t on this factory.');
    return id;
  }

  /** Its owner, or an admin (or the factory's own terminal), takes a waiting one out. */
  private cancel(peer: string | undefined, key: string): QueueItem[] {
    const owner = this.ownerOf(key);
    const all = peer === undefined || peer === owner || this.deps.isAdmin?.(peer) === true;
    if (!all && this.turnOf(key) !== peer) throw new Error('That is another member’s: only its owner or an admin takes it out of the queue.');
    // Who wrote in someone else's chat takes out their own messages only.
    this.deps.host?.dropWaiting(key, 'Taken out of the factory’s queue', ...(all ? [] : [peer]));
    this.queue!.leave(key);
    return this.queueItems(peer);
  }

  /** Auto, pinned or a ceiling for the factory, and a per-member ceiling (64: none). */
  private setLimits(l: QueueLimits): void {
    const q = this.queue!;
    q.setLimits(l.mode === 'pinned' ? { pinned: l.running } : l.mode === 'ceiling' ? { ceiling: l.running } : {});
    q.setPerMember(l.perMember >= NO_CEILING ? undefined : l.perMember);
  }

  /**
   * A conversation's work on a local model (a member's pick, or a local runner): the runtime and the
   * endpoint it runs on, with no sign-in. Undefined: it doesn't run on one. Throws RunsWithWait
   * for a local model that isn't one of the factory's runners.
   */
  localRun(channel: string): LocalRun | undefined {
    const runsWith = this.itemOf(channel)?.runsWith;
    const d = this.deps.discovery;
    const listed = this.runnerList();
    // One the Lucebox doesn't list now isn't a runner: the chat gets why, and what runs.
    const at = runsWith?.kind === 'local' && !listed.some((r) => r.kind === 'local' && r.endpoint === runsWith.endpoint && r.model === runsWith.model) ? runsWith : undefined;
    const state = at && d?.onLucebox(at);
    const runners = at && state?.lucebox ? [...listed, { id: 'not-listed', kind: 'local' as const, endpoint: at.endpoint, model: at.model, label: at.model, ...state }] : listed;
    return runsWith ? localRunOf(runsWith, runners, this.deps.name(), d ? (endpoint) => d.keyFor(endpoint) : undefined, d ? (model) => d.luceboxRun(this.deps.name(), model) : undefined) : undefined;
  }

  /** Before a run on a local model: what its server runs is looked at again, as someone may have changed it since (BLG-1729). */
  private async lookBefore(channel: string): Promise<void> {
    if (this.deps.discovery && this.endpointOf(channel)) await this.deps.discovery.refresh();
  }

  /** The local model server a conversation's work runs on (undefined: none). */
  private endpointOf(channel: string): { readonly url: string; readonly parallel: boolean } | undefined {
    const runsWith = this.itemOf(channel)?.runsWith;
    if (runsWith?.kind === 'local') return { url: runsWith.endpoint, parallel: true };
    if (runsWith?.kind !== 'factory') return undefined;
    const runner = this.runnerList().find((r) => r.id === runsWith.id);
    return runner?.kind === 'local' ? { url: runner.endpoint, parallel: true } : undefined;
  }

  private member(peer: string | undefined): string {
    // FACTORY_GIT names the factory's own GitHub sign-in: a member's never goes there.
    if (!peer || peer === FACTORY_GIT) throw new Error(MINE_FROM_YOUR_APP);
    return peer;
  }

  /** Who asks, and whether they're an admin here (undefined peer: the factory's own terminal). */
  private asking(peer: string | undefined): SignInAsker {
    return { peer, admin: peer !== undefined && (this.deps.isAdmin?.(peer) ?? false) };
  }

  /** The factory's own runners and accounts: its admins (and its own terminal) only, checked here too. */
  private adminOnly(peer: string | undefined): void {
    if (peer !== undefined && !this.deps.isAdmin?.(peer)) throw new Error(FACTORY_OWN_ADMINS_ONLY);
  }

  /** An admin signs the factory's own out (Sign Out in Accounts): its main one, which stays listed. */
  private async signOutFactoryOwn(peer: string | undefined, agent: FactoryAgent): Promise<void> {
    assertFactoryOwnBy(this.asking(peer));
    if (!hasSubscriptions(agent)) throw new Error('OpenCode has no sign-in of its own here.');
    return this.signOutOwn(agent, MAIN_SUBSCRIPTION);
  }

  /**
   * Per agent, the two accounts a run here may use, with their names (BLG-1646): yours (your first
   * sign-in for it) and the factory's own (its main one). Masked accounts only, never a token. The
   * factory's own account (an admin's email, masked) is for its admins only (BLG-1681): members see
   * whose it is ("The factory’s Claude") and whether it's signed in.
   */
  accountsFor(peer: string, admin = this.deps.isAdmin?.(peer) ?? false): AgentAccounts[] {
    const settings = this.deps.store.getState().prefs.subscriptions;
    const { kept } = this.context();
    const book = this.signIns.book();
    const side = (agent: SubscriptionRuntime, id: string, label: string, named: boolean): AccountSide => {
      const key = stateKey(agent, id);
      const signedIn = kept[key]?.signedIn;
      const account = signedIn === false || !named ? undefined : this.own.shown(key, agent, () => this.envOf(agent, id));
      return { label, ...(signedIn !== undefined ? { signedIn } : {}), ...(account ? { account } : {}) };
    };
    return SUBSCRIPTION_RUNTIMES.map((agent): AgentAccounts => {
      const mine = memberSubscriptions(book, settings, agent, peer)[0];
      const factory = factorySubscriptions(book, settings, agent).find((s) => s.id === MAIN_SUBSCRIPTION);
      return {
        agent,
        ...(mine ? { mine: side(agent, mine.id, `Your ${LABEL[agent]}`, true) } : {}),
        ...(factory ? { factory: side(agent, factory.id, `The factory’s ${LABEL[agent]}`, admin) } : {}),
      };
    });
  }

  private context(): RunsWithContext {
    const st = this.deps.store.getState();
    // The factory's own sign-in isn't asked as an added one is: its agent's state on this computer says it (signed out, or not there at all).
    const mainsOut = Object.fromEntries(
      SUBSCRIPTION_RUNTIMES.flatMap((agent) => {
        const key = stateKey(agent, MAIN_SUBSCRIPTION);
        const rt = st.runtimes.find((r) => r.id === agent);
        // Not listed yet (the daemon is starting): nothing is said out.
        const out = st.runtimes.length > 0 && (!rt?.available || rt.state === 'signed_out' || rt.state === 'missing');
        return st.subscriptionState[key]?.signedIn === undefined && out ? [[key, { ...st.subscriptionState[key], signedIn: false }]] : [];
      }),
    );
    return { settings: st.prefs.subscriptions, kept: { ...st.subscriptionState, ...mainsOut }, book: this.signIns.book(), runners: this.runnerList(), now: this.deps.now?.() ?? Date.now() };
  }

  /** What was picked for an item, as it runs now (on a Lucebox: through its gateway). */
  private chosen(id: string): RunsWith | undefined {
    const picked = this.choices.get().items[id];
    return picked && (this.deps.discovery?.routed(picked) ?? picked);
  }

  /** `owner`: whose sign-in it may run on, the member whose turn it is (else the item's owner). */
  private itemOf(channel: string, ctx = this.context()): { readonly owner: string; readonly runsWith: RunsWith } | undefined {
    const owner = this.turnOf(channel);
    if (owner === undefined) return undefined;
    const chosen = this.chosen(channel.slice(3));
    // The factory's own work (no owner) too: its own sign-in, else its local model when that's signed out.
    const runsWith = chosen ?? defaultRunsWith(owner, ctx) ?? { kind: 'factory' as const, id: MAIN_RUNNER('claude') };
    // A member's own sign-in, once it's what their work runs with, stays its pick (BLG-1671): signed out
    // later, it waits for theirs and never moves to the factory's own account by itself.
    if (!chosen && owner && runsWith.kind === 'mine') this.setRunsWith(channel.slice(3), runsWith);
    return { owner, runsWith };
  }

  private github(): GitHubSignIn {
    const gh = this.deps.git?.github;
    if (!gh) throw new Error('GitHub sign-ins aren’t set up on this factory.');
    return gh;
  }

  private addRunner(add: RunnerAdd): Runner | Promise<unknown> {
    // The factory's own GitHub: the same device sign-in, kept as the factory's.
    if (add.kind === 'github') return this.github().start(FACTORY_GIT);
    // A model server's port, and its key (BLG-1642): answers what the factory finds there, never the key.
    if (add.kind === 'server') {
      if (!this.deps.discovery) throw new Error('This factory doesn’t look for model servers.');
      return this.deps.discovery.addServer(add.port, add.key).then((found) => found ?? null);
    }
    if (add.kind !== 'local') throw new Error('The factory’s own sign-in is the one its Linux user has: sign it in at the factory with its own command. Keys come later.');
    const id = `local-${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;
    this.runners.set({ local: [...this.runners.get().local, { id, endpoint: add.endpoint, model: add.model }] });
    return this.runnerList().find((r) => r.id === id)!;
  }

  private async removeRunner(id: string): Promise<void> {
    if (id === 'github') return this.github().signOut(FACTORY_GIT);
    const own = this.runnerList().find((r) => r.id === id && r.kind === 'subscription');
    if (own?.kind === 'subscription' && own.agent !== 'opencode') return this.signOutOwn(own.agent, id.slice(own.agent.length + 1));
    const server = /^server-(\d{1,5})$/.exec(id);
    if (server && this.deps.discovery) return this.deps.discovery.removeServer(Number(server[1]));
    if (id.startsWith('found-')) throw new Error('This model was found on the factory by itself: stop its server there to take it away.');
    const local = this.runners.get().local;
    if (!local.some((r) => r.id === id)) throw new Error('Only a local model is removed here; a sign-in is removed by its owner.');
    this.runners.set({ local: local.filter((r) => r.id !== id) });
  }

  /**
   * Sign Out on one of the factory's own sign-ins (never a member's: runnerList has none): the main
   * one is its Linux user's login, so its provider's logout runs there and it stays listed, signed
   * out; an added one goes as Subscriptions removes it.
   */
  private async signOutOwn(agent: SubscriptionRuntime, sub: string): Promise<void> {
    const subs = this.deps.subscriptions;
    if (sub !== MAIN_SUBSCRIPTION) return subs.remove(agent, sub);
    const key = stateKey(agent, sub);
    try {
      await this.own.signOut(key, agent, this.envOf(agent, sub));
    } catch (err) {
      // Still signed in (or not known): asked again, so what's shown is what's true.
      await subs.check().catch(() => undefined);
      throw err;
    }
    // Signed out: said at once, so the next run waits (Subscriptions may not ask the main one by itself).
    this.markOwn(key, false);
    await subs.check().catch(() => undefined);
  }

  /**
   * Where a subscription's CLI keeps its sign-in. The factory's main one is its Linux user's own
   * login (~/.claude, ~/.codex, or the Keychain): no folder of Beluga's, so nothing is set. Never
   * Subscriptions.env for it: that makes an empty folder of Beluga's, where a logout or an account
   * check finds nothing and the real login stays.
   */
  private envOf(agent: SubscriptionRuntime, id: string): Readonly<Record<string, string>> {
    return id === MAIN_SUBSCRIPTION ? {} : this.deps.subscriptions.env(agent, id);
  }

  /** How an owner's own Claude there signs in ('' the factory's own); undefined: none of theirs there. */
  claudeEnv(owner: string): Readonly<Record<string, string>> | undefined {
    if (owner === '') return this.envOf('claude', MAIN_SUBSCRIPTION);
    const mine = memberSubscriptions(this.signIns.book(), this.deps.store.getState().prefs.subscriptions, 'claude', owner)[0];
    return mine && this.envOf('claude', mine.id);
  }

  /** An owner's own agents there, and whether each is signed in, as last known. */
  agentsOf(owner: string): Array<{ readonly agent: string; readonly signedIn?: boolean }> {
    return this.signInReadings().filter((r) => r.owner === owner).map((r) => ({ agent: r.key.split(':')[0]!, ...(r.signedIn !== undefined ? { signedIn: r.signedIn } : {}) }));
  }

  /** A sign-in there ended well: what's known of it is asked again at once. */
  private async signedIn(agent: SubscriptionRuntime, id: string): Promise<void> {
    const key = stateKey(agent, id);
    this.own.forget(key);
    if (id === MAIN_SUBSCRIPTION) this.markOwn(key, true);
    await this.deps.subscriptions.check();
  }

  private markOwn(key: string, signedIn: boolean): void {
    const st = this.deps.store.getState().subscriptionState;
    this.deps.store.dispatch({ type: 'subscription_state', states: { ...st, [key]: { ...st[key], signedIn } } });
  }
}

/** What the daemon gives it: its own session's store and subscriptions. */
interface SessionLike {
  readonly workbench?: { beforeSetup?: (ws: Workspace) => Promise<void> | undefined } & AtWorkSession['workbench'];
  readonly store: Store;
  readonly subscriptions: Subscriptions;
  readonly host: FactoryHostSide;
  readonly workspaces?: NonNullable<FactoryRunsDeps['workspaces']> & CleanupWorkspaces;
  /** Its variables (core/env-vars.ts): names read, one set at a time. */
  readonly env?: { get(projectId: string): { readonly vars: ReadonlyArray<{ readonly key: string }>; readonly dotenvKeys: readonly string[] }; setOne(projectId: string, key: string, value: string | undefined): void };
}

/** On a factory's daemon: Runs With attached, its methods answered beside the factory's host. */
export async function startFactoryRuns(session: SessionLike, home: string, name: () => string): Promise<FactoryRuns> {
  const [{ signInCommand }, { realSetupDeps, findProgram }, { attachFactoryExtension, memberPolicyOf }, { systemPressure }, gitOwner, { GitHubSignIn }, { attachCloneEnv }, { execFile }, { FactoryHealth }, upkeepParts] = await Promise.all([
    import('../agent/runtime/registry.js'),
    import('../machines/setup.js'),
    import('./host.js'),
    import('./pressure.js'),
    import('./git-owner.js'),
    import('./github-sign-in.js'),
    import('../machines/ready.js'),
    import('../core/proc.js'),
    import('./health.js'),
    import('./upkeep-run.js'),
  ]);
  const spawn = realSetupDeps(name).spawn;
  const dir = path.join(home, 'factory');
  const book = new gitOwner.GitOwnerBook(path.join(dir, 'git'));
  const helper = gitOwner.credentialHelper(path.join(dir, 'bin'));
  const run = (file: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => execFile(file, [...args], { env: { ...process.env, ...env }, timeout: 30_000, windowsHide: true }, (err, stdout) => resolve({ code: err ? 1 : 0, out: String(stdout) })));
  const github = new GitHubSignIn({ book, gh: () => findProgram('gh'), spawn, run, name, changed: () => factoryChanged(session) });
  attachCloneEnv(session, (asker) => gitOwner.cloneGitEnv(asker, book, helper));
  // An unattended run's end (BLG-1541): its work committed on its branch as its owner, a draft pull request when asked, its notes read.
  const inTree = (cwd: string, file: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => execFile(file, [...args], { cwd, env: { ...process.env, ...env }, timeout: 60_000, windowsHide: true }, (err, stdout) => resolve({ code: err ? 1 : 0, out: String(stdout).trim() })));
  const finish = (channel: string): FinishPort => {
    const env = runs.gitEnv(channel) ?? {};
    return {
      commit: async (cwd, message) => {
        if (!(await inTree(cwd, 'git', ['status', '--porcelain'], env)).out) return undefined;
        await inTree(cwd, 'git', ['add', '-A'], env);
        if ((await inTree(cwd, 'git', ['commit', '-m', message], env)).code !== 0) return undefined;
        return (await inTree(cwd, 'git', ['rev-parse', 'HEAD'], env)).out || undefined;
      },
      draftPr: async (cwd, title, body) => {
        const gh = await findProgram('gh');
        if (!gh || (await inTree(cwd, 'git', ['push', '-u', 'origin', 'HEAD'], env)).code !== 0) return undefined;
        const made = await inTree(cwd, gh, ['pr', 'create', '--draft', '--title', title, '--body', body], env);
        return made.code === 0 ? made.out.split('\n').find((l) => /^https:\/\//.test(l)) : undefined;
      },
      notes: (cwd) => {
        try {
          return readFileSync(path.join(cwd, NOTES_FILE), 'utf8');
        } catch {
          return undefined;
        }
      },
    };
  };
  const { ProjectEnv } = await import('./project-env.js');
  const projectEnv = new ProjectEnv(dir);
  // A sentinel's scripts, queries and calls there get what an agent's run gets: the project's variables, as an admin set them.
  addViewVars((cwd) => {
    const project = session.store.getState().projects.find((p) => isUnder(p.root, cwd));
    return project ? projectEnv.envFor(project.id) : {};
  });
  // Its model servers, found by themselves, their keys kept with projects' variables (BLG-1642).
  const { ModelDiscovery } = await import('./model-discovery.js');
  const discovery = new ModelDiscovery({ dir, keys: projectEnv, onChange: () => factoryChanged(session) }).start();
  const [{ EnvWaits }, { screenDoorOf }] = await Promise.all([import('./env-waits.js'), import('../machines/registry.js')]);
  const envWaits = new EnvWaits({
    name,
    worktrees: () => session.store.getState().projects.flatMap((p) => p.workspaces),
    ownerOf: (id) => memberPolicyOf(session)?.workOwner?.(id),
    apps: (peer) => screenDoorOf(session)?.envApps(peer) ?? [],
    ask: (app, id, wait, timeoutMs) => screenDoorOf(session)?.askEnvApp(app, id, wait, timeoutMs) ?? Promise.reject(new Error('Beluga is starting')),
  });
  // Its setup may read them too (a database client made from the schema).
  if (session.workbench) session.workbench.beforeSetup = (ws) => envWaits.look(ws);
  const runs: FactoryRuns = new FactoryRuns({
    envWaits,
    discovery,
    projectEnv: (projectId) => projectEnv.envFor(projectId),
    store: session.store,
    subscriptions: session.subscriptions,
    host: session.host,
    dir,
    name,
    command: (runtime, env) => signInCommand(runtime, env),
    spawn,
    git: { book, helper, github, changed: () => factoryChanged(session) },
    // The access book says whose each item is and which are Private (a member's new work is).
    owners: (id) => memberPolicyOf(session)?.owned?.(id)?.owner,
    privates: (id) => memberPolicyOf(session)?.owned?.(id)?.access === 'private',
    worksIn: (peer, id) => memberPolicyOf(session)?.worksIn?.(peer, id),
    mayPost: (peer, id) => memberPolicyOf(session)?.mayPostIn?.(peer, id),
    finish,
    ownSignIn: await (await import('./own-sign-ins.js')).cliOwnSignIn(),
    isAdmin: (peer) => memberPolicyOf(session)?.admins().includes(peer) ?? false,
    ...(session.workspaces ? { workspaces: session.workspaces } : {}),
  })
    .attach()
    .watch(systemPressure());
  attachGitAs((cwd) => runs.gitAs(cwd));
  // Health every few minutes, and cleanup and the backup once a day (BLG-1542).
  const notify = (text: string, level: 'ok' | 'warn' | 'bad'): void => session.store.dispatch({ type: 'system', channel: 'room', text: `${name()}: ${text}`, level: level === 'ok' ? 'info' : 'warn' });
  const health = new FactoryHealth(upkeepParts.healthPorts(runs, home, notify), () => ({ minFreeBytes: runs.upkeep().minFreeGb * 1024 ** 3 }));
  runs.attachHealth(health.watch());
  // Start Something There from a member's phone (BLG-1682): a new chat with their first message, as them
  // (this runs in their call, so the chat is theirs, as when their app starts one here).
  const { HANDLERS } = await import('../ipc/handlers.js');
  runs.attachStart(async (text) => {
    const ws = (await HANDLERS['workspaces.startChat'](session as never, 'chats', text, undefined, undefined)) as { readonly id: string } | undefined;
    if (!ws) throw new Error('The factory couldn’t start the chat.');
    return { topic: `ws:${ws.id}` };
  });
  // An admin's update from the app (BLG-1651): the latest release, or a server file from their Mac.
  const [{ FactoryUpdateHere, detachedRun }, { FactoryAutoUpdate }, { latestRelease }, { factoryAtWork }, { belugaEnv }, { belugaChannel }, { installedVersion }, { accessSync, constants }] = await Promise.all([import('./update-here.js'), import('./auto-update.js'), import('./release-check.js'), import('./at-work.js'), import('../core/beluga-env.js'), import('../core/channel.js'), import('../core/version.js'), import('node:fs')]);
  const serverRoot = belugaEnv('SERVER_ROOT');
  const atWork = (): Promise<string[]> => factoryAtWork(session, dir, runs.queue?.runs().running.length ?? 0);
  const updater = new FactoryUpdateHere({
    dir,
    ...(serverRoot ? { serverRoot } : {}),
    version: installedVersion(),
    channel: belugaChannel(),
    writable: (folder) => {
      try {
        accessSync(folder, constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    running: atWork,
    latest: () => latestRelease(),
    hold: (why) => runs.queue?.hold({ kind: 'update' }, why),
    detached: detachedRun,
    notify: (text) => notify(text, 'warn'),
  });
  updater.resume();
  runs.attachUpdate(updater);
  // Automatic updates, when an admin turned them on: to a newer release, only when nothing runs (BLG-1574).
  new FactoryAutoUpdate({
    enabled: () => runs.upkeep().autoUpdate,
    running: atWork,
    newer: () => updater.newer(),
    ...(serverRoot && belugaChannel() === 'stable' ? { update: () => updater.stable() } : {}),
    notify: (text) => notify(text, 'warn'),
    file: path.join(dir, 'auto-update.json'),
  }).watch();
  // Set up before BLG-1651: its service would end an update with Beluga.
  const { keepUpdatesAlive, serviceEnv } = await import('../cli/service.js');
  await keepUpdatesAlive(serviceEnv()).catch(() => undefined);
  // Usage in money, as runs report it: counted against today's limit on the factory's keys (BLG-1574).
  const costs = new Map<string, number>();
  session.store.subscribe(() => {
    for (const w of session.store.getState().projects.flatMap((p) => p.workspaces)) {
      const cost = w.usage?.cost ?? 0;
      const was = costs.get(w.id);
      costs.set(w.id, cost);
      if (was !== undefined && cost > was) runs.usage(`ws:${w.id}`, cost - was);
    }
  });
  // Set it up from afar (BLG-1557): tools of the fixed list, projects by URL, variables by name.
  const { FactorySetupHere } = await import('./setup-here.js');
  const { readyingOf } = await import('../machines/ready.js');
  const { currentAsker: asker } = await import('../core/client-context.js');
  runs.attachSetup(
    new FactorySetupHere({
      dir,
      // An install can take minutes (Docker): up to a quarter of an hour.
      sh: (command) => new Promise((resolve) => execFile('sh', ['-c', command], { cwd: home, timeout: 15 * 60_000, windowsHide: true }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: `${String(stdout)}${String(stderr)}` }))),
      projects: () => session.store.getState().projects.map((p) => ({ id: p.id, name: p.name, variables: projectEnv.names(p.id) })),
      setVariable: (projectId, key, value) => projectEnv.set(projectId, key, value),
      importEnv: (projectId, text) => projectEnv.importText(projectId, text),
      ready: { start: (origin, by) => readyingOf(session as never, name).start(origin, undefined, undefined, by), status: (id) => readyingOf(session as never, name).status(id) as never },
      runners: () => runs.runnerList(),
      signIns: () => runs.signInReadings(),
      slack: () => factoriesOf(session)[0]?.slack.connected,
      who: () => {
        const by = asker();
        return by?.kind === 'member' ? { peer: by.id, name: by.name } : { name: `${name()}’s own terminal` };
      },
    }),
  );
  upkeepParts.startDailyUpkeep(runs, { home, dir, notify, ...(session.workspaces ? { workspaces: session.workspaces } : {}), store: session.store });
  attachFactoryExtension(session, runs);
  // Tools there (MCP servers): each member's own, and the factory's.
  const { FactoryToolsHere } = await import('./tools/service.js');
  const isAdmin = (peer: string): boolean => memberPolicyOf(session)?.admins().includes(peer) ?? false;
  const tools: InstanceType<typeof FactoryToolsHere> = new FactoryToolsHere({ dir, name, isAdmin, turnOf: (channel) => runs.turnOf(channel), chrome: (owner, still) => chrome.forRun(owner, still), changed: () => void care.recheck().catch(() => undefined) });
  attachFactoryExtension(session, tools, 'tools');
  session.host.attachTools?.((channel, acts) => tools.openFor(channel, acts));
  // A Chrome for each person, and what looks after the whales there (factory/chrome, factory/doctor).
  const [{ Chromes }, { realChromePorts }, { FactoryChromeHere }, { attachCare, attachChromeHere }, { FactoryCare }, { sentinelOf }, { accountOf }] = await Promise.all([import('./chrome/chromes.js'), import('./chrome/real.js'), import('./chrome/service.js'), import('./chrome/registry.js'), import('./doctor/care.js'), import('../core/sentinel/registry.js'), import('./sentinel-rule.js')]);
  const asks = new JsonFile(path.join(dir, 'chrome-asks.json'), z.object({ peers: z.array(z.string().max(200)).max(200) }), { peers: [] });
  const chromes = new Chromes(tools.homes, realChromePorts({ claudeEnv: (owner) => runs.claudeEnv(owner), changed: () => (factoryChanged(session), void care.recheck().catch(() => undefined)) }));
  const care: InstanceType<typeof FactoryCare> = new FactoryCare({
    dir,
    name,
    ownerOf: accountOf,
    facts: async (owner) => {
      const [rows, disk] = await Promise.all([tools.rows(owner), upkeepParts.healthPorts(runs, home, () => undefined).disk().catch(() => undefined)]);
      return { tools: rows, agents: runs.agentsOf(owner), ...(chromes.isSetUp(owner) ? { chrome: chromes.view(owner) } : {}), ...(disk ? { disk: { freeBytes: disk.freeBytes, minFreeBytes: Math.min(runs.upkeep().minFreeGb, 1) * 1024 ** 3 } } : {}) };
    },
    repair: async (owner, f) => {
      if (f.part === 'chrome') return chromes.restart(owner);
      if (f.fix?.do === 'tool') tools.tryAgain(owner, f.fix.tool);
    },
    goOn: (id) => {
      const s = sentinelOf(session)?.list().find((x) => x.id === id && !x.paused);
      if (s) sentinelOf(session)!.start(s.id, 'event', { kind: 'manual', summary: 'What it waited for is there now' });
    },
    changed: () => factoryChanged(session),
  });
  const chrome: InstanceType<typeof FactoryChromeHere> = new FactoryChromeHere(chromes, {
    name,
    isAdmin,
    isMember: (peer) => memberPolicyOf(session)?.isMember(peer) ?? false,
    asks: { get: () => asks.get().peers, set: (peers) => asks.set({ peers: [...peers] }) },
    care: () => care,
    whaleName: (id) => sentinelOf(session)?.list().find((x) => x.id === id)?.name,
  });
  attachFactoryExtension(session, chrome, 'chrome');
  attachChromeHere(session, chrome);
  attachCare(session, care);
  setInterval(() => chromes.tick(), 60_000).unref();
  process.once('exit', () => chromes.stopAll());
  care.watch();
  // Who runs and waits changed: members' counts and places in line reach their links (BLG-1641).
  runs.queue?.onChange(() => factoryChanged(session));
  return runs;
}

/** Each member's row with how much of their work runs and waits in the queue now. */
const withCounts = (members: FactoryView['members'], by: Readonly<Record<string, { readonly running: number; readonly queued: number }>>): FactoryView['members'] =>
  members.map((m) => ({ ...m, running: by[m.peerId]?.running ?? 0, queued: by[m.peerId]?.queued ?? 0 }));
