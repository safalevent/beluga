import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { belugaHome } from '../../home.js';
import type { Action, Store } from '../../store.js';
import type { Board, IssuePatch } from '../board.js';
import { type Actor, BRIEF_SECTIONS, type Issue, PROVIDER_INFO, boardOf, type ProjectSync, SYNC_PROVIDERS, type SyncErrorCode, type SyncProvider, isArchived, isOpen } from '../model.js';
import { SYNCED, type SyncedField, fieldsOf, markdownToBrief, printsOf } from './fields.js';
import { JiraProvider, type JiraOptions, jiraKeyProblem } from './jira.js';
import { LinearProvider, type LinearOptions, linearKeyProblem } from './linear.js';
import { type IssueFields, type Provider, type RemoteIssue, type RemotePerson, type RemoteTeam, SyncError } from './provider.js';
import { YouTrackProvider, type YouTrackOptions, youTrackKeyProblem } from './youtrack.js';
import { paced } from '../../power-saver.js';

/**
 * A project's board kept in step with a team in another tracker (a Linear team, a Jira or YouTrack project), both ways. Issues there
 * become tasks here and tasks here become issues there. For each field, whichever side changed it
 * since the two last agreed wins; when both did, the newer change does. Each link keeps a
 * fingerprint of both sides (sync/fields.ts), so a sync sends only what changed and never loops.
 * Autosync asks the tracker every minute and sends a change made here a few seconds after it's
 * made. Keys live in ~/.beluga/task-sync.json, readable only by you, and never leave this computer:
 * screens get `board.sync` (the team, when it last synced, what went wrong).
 */

/** Autosync asks the tracker this often. */
export const AUTO_MS = 60_000;
/** A change here goes out this long after the last one in a row. */
export const SOON_MS = 4_000;
/** Look back a little before the last change seen, in case two clocks disagree (what didn't change is skipped). */
const OVERLAP_MS = 2_000;
/** While a sync runs, screens hear how far it got this often (the count of tasks linked climbs). */
const PROGRESS_MS = 400;
/** Tasks handled between letting the rest of Beluga run (a first pull can bring hundreds). */
const YIELD_EVERY = 20;
/** A teammate's claim to send a task that hasn't turned into a link for this long is taken over. */
export const CLAIM_MS = 10 * 60_000;

const breathe = (): Promise<void> => new Promise((r) => setImmediate(r));

/** What the team says about a task in the tracker: its issue there, or which Mac is sending it now. */
export type TeamTracker =
  | { readonly provider: SyncProvider; readonly team?: string; readonly id: string; readonly key: string; readonly url: string }
  | { readonly provider: SyncProvider; readonly team?: string; readonly claim: string; readonly at: number };

/**
 * A team board (core/team/board-sync.ts) as sync needs it. On a team board, every teammate's Mac
 * may sync the same project with the tracker, so a task's link travels with the task, and sending
 * a new task there goes through a claim first: one Mac says it sends it, and does so on its next
 * pass if the claim still stands (the team's last word wins on every Mac alike).
 */
export interface SyncTeam {
  readonly self: string;
  /** The team's word on a task (undefined: not a team task, or nothing said yet). */
  trackerOf(issueId: string): TeamTracker | undefined;
  /** Whether a task is on a team board. */
  teamedTask(issueId: string): boolean;
  /** Tell the team this Mac sends the task to the tracker. */
  claimTracker(issueId: string, claim: Extract<TeamTracker, { claim: string }>): void;
  /** A claim in your name is this computer's (left out: it is). Another computer of yours claims as you too. */
  claimedHere?(issueId: string, at: number): boolean;
  /** Your other computers with a worktree on a task. */
  workingOn?(issueId: string): readonly string[];
  /** Someone on the team has a worktree on a task: every Mac says the same. */
  busy?(issueId: string): boolean;
  /** A teammate's task that they send to the tracker themselves, or keep out of it. */
  theirsToSend?(issue: Issue): boolean;
  /** A teammate's change won here. */
  onChange(fn: (c: { readonly issue: Issue; readonly won: Readonly<Record<string, unknown>> }) => void): void;
}

/** The number in a tracker's key ("ENG-12": 12). */
export function trackerNumber(key: string): number | undefined {
  const n = Number(/-(\d{1,9})$/.exec(key)?.[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

const isLinkWord = (t: TeamTracker | undefined): t is Extract<TeamTracker, { id: string }> => Boolean(t && 'id' in t);

const ErrorSchema = z.object({ code: z.enum(['auth', 'offline', 'rate_limited', 'remote', 'unknown']), message: z.string(), at: z.number() });
const EntrySchema = z.object({
  provider: z.enum(SYNC_PROVIDERS),
  key: z.string().min(1),
  teamId: z.string().min(1),
  team: z.string(),
  teamKey: z.string(),
  workspace: z.string().optional(),
  auto: z.boolean().default(true),
  /** Tasks that were here before connecting go there too (open ones). */
  pushExisting: z.boolean().default(false),
  connectedAt: z.number(),
  /** The newest change seen there (the tracker's clock). */
  cursor: z.number().optional(),
  syncedAt: z.number().optional(),
  error: ErrorSchema.optional(),
  /** The board's keys were set to start like the tracker's (its team key), once after connecting. */
  keys: z.boolean().optional(),
  /** Tasks of teammates who sync the tracker themselves: never sent from here, also once the team is over. */
  theirs: z.array(z.string()).optional(),
});
type Entry = z.infer<typeof EntrySchema>;

export const SyncFileSchema = z.object({ projects: z.record(z.string(), EntrySchema).default({}) });
type SyncFile = z.infer<typeof SyncFileSchema>;
const EMPTY: SyncFile = { projects: {} };

export const syncPath = (): string => path.join(belugaHome(), 'task-sync.json');

function loadFile(file: string): SyncFile {
  try {
    const parsed = SyncFileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : EMPTY;
  } catch {
    return EMPTY;
  }
}

function saveFile(data: SyncFile, file: string): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

export interface ConnectSync {
  readonly provider: SyncProvider;
  readonly key: string;
  readonly teamId: string;
  readonly auto?: boolean;
  readonly pushExisting?: boolean;
}

export interface TaskSyncDeps {
  readonly store: Store;
  readonly board: Board;
  /** Where the keys are kept; null: only in memory (tests, the demo). */
  readonly file?: string | null;
  /** The tracker for a key (tests pass a fake one). */
  readonly provider?: (kind: SyncProvider, key: string) => Provider;
  readonly linear?: LinearOptions;
  readonly jira?: JiraOptions;
  readonly youtrack?: YouTrackOptions;
  readonly now?: () => number;
  readonly autoMs?: number;
  readonly soonMs?: number;
}

/** What the result of one sync says. */
export interface SyncResult {
  readonly pulled: number;
  readonly pushed: number;
  readonly created: number;
  readonly failed: number;
}

export function keyProblem(kind: SyncProvider, key: string): string | undefined {
  switch (kind) {
    case 'linear':
      return linearKeyProblem(key);
    case 'jira':
      return jiraKeyProblem(key);
    case 'youtrack':
      return youTrackKeyProblem(key);
  }
}

export class TaskSync {
  private data: SyncFile;
  private readonly running = new Map<string, Promise<SyncResult | undefined>>();
  private readonly soon = new Map<string, ReturnType<typeof setTimeout>>();
  /** Sync Now pressed while a sync ran: one more follows it. */
  private readonly again = new Set<string>();
  /** When screens last heard how a running sync is doing. */
  private readonly told = new Map<string, number>();
  private team?: SyncTeam;
  private timer?: ReturnType<typeof setInterval>;
  private off?: () => void;

  constructor(private readonly deps: TaskSyncDeps) {
    this.data = deps.file === null ? EMPTY : loadFile(deps.file ?? syncPath());
    for (const id of Object.keys(this.data.projects)) this.publish(id);
  }

  /** A Linear key a board syncs with, for the whales that answer there (core/outside); it stays on this computer. */
  anyLinearKey(): string | undefined {
    return Object.values(this.data.projects).find((e) => e.provider === 'linear')?.key;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private providerFor(kind: SyncProvider, key: string): Provider {
    if (this.deps.provider) return this.deps.provider(kind, key);
    switch (kind) {
      case 'linear':
        return new LinearProvider(key, this.deps.linear);
      case 'jira':
        return new JiraProvider(key, this.deps.jira);
      case 'youtrack':
        return new YouTrackProvider(key, this.deps.youtrack);
    }
  }

  private save(): void {
    if (this.deps.file !== null) saveFile(this.data, this.deps.file ?? syncPath());
  }

  private put(projectId: string, entry: Entry | undefined): void {
    const { [projectId]: _old, ...others } = this.data.projects;
    this.data = { projects: entry ? { ...others, [projectId]: entry } : others };
    this.save();
  }

  /** What screens may know: the team, autosync, when it last synced, what went wrong. */
  private publish(projectId: string): void {
    const e = this.data.projects[projectId];
    if (!e) return void this.deps.store.dispatch({ type: 'board_sync', projectId });
    const linked = this.deps.board.list().filter((i) => i.projectId === projectId && i.link?.provider === e.provider).length;
    const sync: ProjectSync = {
      provider: e.provider,
      ...(e.workspace ? { workspace: e.workspace } : {}),
      team: e.team,
      teamKey: e.teamKey,
      auto: e.auto,
      ...(this.running.has(projectId) ? { syncing: true } : {}),
      ...(this.again.has(projectId) ? { again: true } : {}),
      ...(e.syncedAt ? { syncedAt: e.syncedAt } : {}),
      linked,
      ...(e.error ? { error: e.error } : {}),
    };
    this.deps.store.dispatch({ type: 'board_sync', projectId, sync });
  }

  /** The Linear key a project syncs with (for its whales' Linear trigger); none: it syncs with something else, or not. It never goes to a screen. */
  linearKey(projectId: string): string | undefined {
    const e = this.data.projects[projectId];
    return e?.provider === 'linear' ? e.key : undefined;
  }

  // ------------------------------------------------------------------ connecting

  /** Check a key: the tracker's workspace and its teams, to pick one. */
  async teams(kind: SyncProvider, raw: string): Promise<{ readonly workspace?: string; readonly teams: readonly RemoteTeam[] }> {
    const key = raw.trim();
    const problem = keyProblem(kind, key);
    if (problem) throw new Error(problem);
    try {
      return await this.providerFor(kind, key).teams();
    } catch (err) {
      throw new Error(err instanceof SyncError ? err.message : `Couldn’t check the key with ${PROVIDER_INFO[kind].label}`);
    }
  }

  /** What a project's board syncs with, its key too: for the daemon alone (core/team/tracker-key.ts), never a screen. */
  tracked(projectId: string): { readonly provider: SyncProvider; readonly key: string; readonly teamId: string; readonly team: string } | undefined {
    const e = this.data.projects[projectId];
    return e && { provider: e.provider, key: e.key, teamId: e.teamId, team: e.team };
  }

  /** Who's in the team or project this board syncs with, to invite them to Beluga (BLG-1944). */
  async people(projectId: string): Promise<{ readonly people: readonly RemotePerson[] }> {
    const e = this.data.projects[projectId];
    if (!e) throw new Error('This project doesn’t sync with a tracker');
    try {
      const people = await this.providerFor(e.provider, e.key).people(e.teamId);
      return { people: [...people].sort((a, b) => a.name.localeCompare(b.name)) };
    } catch (err) {
      const { label } = PROVIDER_INFO[e.provider];
      // A permission it lacks, or a server too old to say.
      if (err instanceof SyncError && err.code === 'remote') throw new Error(`${label} doesn’t let this account see who is on ${e.team}. You can still invite people yourself, from Friends.`);
      throw new Error(err instanceof SyncError ? err.message : `Couldn’t ask ${label} who is on ${e.team}`);
    }
  }

  /** Link a project to a team: the key is kept, and the first sync starts. */
  async connect(projectId: string, input: ConnectSync): Promise<{ readonly team: string }> {
    if (!this.deps.store.getState().projects.some((p) => p.id === projectId)) throw new Error('That project is gone');
    const key = input.key.trim();
    const { workspace, teams } = await this.teams(input.provider, key);
    const team = teams.find((t) => t.id === input.teamId);
    if (!team) throw new Error('That team isn’t there any more: pick another');
    const before = this.data.projects[projectId];
    // Another tracker or team than before: the old links mean nothing there.
    if (before && (before.provider !== input.provider || before.teamId !== team.id)) this.unlinkAll(projectId);
    this.put(projectId, {
      provider: input.provider,
      key,
      teamId: team.id,
      team: team.name,
      teamKey: team.key,
      ...(workspace ? { workspace } : {}),
      auto: input.auto ?? true,
      pushExisting: input.pushExisting ?? false,
      connectedAt: before?.teamId === team.id ? before.connectedAt : this.now(),
      ...(before?.teamId === team.id && before.cursor ? { cursor: before.cursor } : {}),
    });
    this.publish(projectId);
    void this.sync(projectId).catch(() => undefined);
    return { team: team.name };
  }

  /** Forget the key and stop syncing; tasks stay, unlinked. Nothing in the tracker is touched. */
  disconnect(projectId: string): void {
    if (!this.data.projects[projectId]) return;
    this.put(projectId, undefined);
    this.unlinkAll(projectId);
    this.publish(projectId);
  }

  setAuto(projectId: string, on: boolean): void {
    const e = this.data.projects[projectId];
    if (!e) throw new Error('This project doesn’t sync with a tracker');
    this.put(projectId, { ...e, auto: on });
    this.publish(projectId);
    if (on) void this.sync(projectId).catch(() => undefined);
  }

  private unlinkAll(projectId: string): void {
    for (const issue of this.deps.board.list()) if (issue.projectId === projectId && issue.link) this.deps.board.setLink(issue.id, undefined);
  }

  // ------------------------------------------------------------------ syncing

  /** Sync one project now (or every connected one, one after another). */
  async sync(projectId?: string): Promise<SyncResult | undefined> {
    if (!projectId) {
      for (const id of Object.keys(this.data.projects)) await this.sync(id);
      return undefined;
    }
    if (!this.data.projects[projectId]) throw new Error('This project doesn’t sync with a tracker');
    const busy = this.running.get(projectId);
    if (busy) return busy;
    const run = this.run(projectId).finally(() => {
      this.running.delete(projectId);
      this.told.delete(projectId);
      this.publish(projectId);
      // Sync Now pressed meanwhile: what changed since this one started goes now.
      if (this.again.delete(projectId) && this.data.projects[projectId]) void this.sync(projectId).catch(() => undefined);
    });
    this.running.set(projectId, run);
    this.publish(projectId);
    return run;
  }

  /** Sync Now: a sync starts, or, while one runs, another follows it (a press is never lost). */
  async syncNow(projectId?: string): Promise<void> {
    const ids = projectId ? [projectId] : Object.keys(this.data.projects);
    for (const id of ids) {
      if (!this.data.projects[id]) throw new Error('This project doesn’t sync with a tracker');
      if (this.running.has(id)) {
        this.again.add(id);
        this.publish(id);
      } else await this.sync(id);
    }
  }

  /** How far a running sync got, for screens: at most every PROGRESS_MS, and a breath for the rest of Beluga. */
  private async progress(projectId: string, step: number): Promise<void> {
    const at = Date.now();
    if (at - (this.told.get(projectId) ?? 0) >= PROGRESS_MS) {
      this.told.set(projectId, at);
      this.publish(projectId);
    }
    if (step % YIELD_EVERY === YIELD_EVERY - 1) await breathe();
  }

  private async run(projectId: string): Promise<SyncResult | undefined> {
    const start = this.data.projects[projectId];
    if (!start) return undefined;
    const provider = this.providerFor(start.provider, start.key);
    const counts = { pulled: 0, pushed: 0, created: 0, failed: 0 };
    let cursor = start.cursor;
    let error: Entry['error'];
    let claimed = false;
    let step = 0;
    try {
      // Teammates' links first (a teammate's Mac may have linked or sent these already).
      this.adoptTeamLinks(projectId, start.provider, start.teamId);
      this.settleTwins(projectId, start.provider);
      if (!start.keys) this.followPrefix(projectId, start);
      this.noteTheirs(projectId);
      const pulled = await provider.changed(start.teamId, start.cursor === undefined ? undefined : start.cursor - OVERLAP_MS);
      const seen = new Set<string>();
      // New there: brought over first, so parents are here before their sub-tasks look for them.
      for (const remote of pulled) {
        if (this.byRemote(projectId, start.provider, remote.id)) continue;
        this.each(counts, () => this.bringOver(projectId, start, remote));
        await this.progress(projectId, step++);
      }
      for (const remote of pulled) {
        seen.add(remote.id);
        cursor = Math.max(cursor ?? 0, remote.updatedAt);
        const issue = this.byRemote(projectId, start.provider, remote.id);
        // Private here (BLG-501): left alone both ways until it's shared again.
        if (issue && !issue.private) await this.eachAsync(counts, () => this.merge(provider, start, issue, remote, counts));
        await this.progress(projectId, step++);
      }
      // New here: sent over, parents first (on a team board, by the one Mac whose claim stands).
      for (const issue of this.toSend(projectId, this.data.projects[projectId] ?? start)) {
        const go = this.maySend(issue, start);
        if (go === 'claimed') claimed = true;
        if (go !== 'send') continue;
        await this.eachAsync(counts, () => this.send(provider, start, issue, counts));
        await this.progress(projectId, step++);
      }
      // Changed here only (the tracker's side is as it was).
      for (const issue of this.deps.board.list()) {
        if (issue.projectId !== projectId || issue.link?.provider !== start.provider || seen.has(issue.link.id) || isArchived(issue) || issue.private) continue;
        await this.eachAsync(counts, () => this.merge(provider, start, issue, undefined, counts));
        await this.progress(projectId, step++);
      }
      // Every linked task called what the tracker calls it (RAT-163 here as there).
      this.matchKeys(projectId, start);
      if (counts.failed) error = { code: 'remote', message: `${counts.failed === 1 ? 'A task' : `${counts.failed} tasks`} couldn’t be synced. Beluga tries again next time.`, at: this.now() };
    } catch (err) {
      const e = err instanceof SyncError ? err : new SyncError('unknown');
      error = { code: e.code, message: e.message, at: this.now() };
    }
    // Disconnected, or connected to another team, while syncing: nothing to keep.
    const now = this.data.projects[projectId];
    if (!now || now.teamId !== start.teamId || now.key !== start.key) return counts;
    const { error: _old, ...rest } = now;
    const ok = !error || error.code === 'remote';
    this.put(projectId, { ...rest, ...(cursor !== undefined ? { cursor } : {}), ...(ok ? { syncedAt: this.now() } : {}), ...(error ? { error } : {}) });
    // Tasks this Mac claimed for the team go on the next pass, once teammates have heard (autosync or not).
    if (claimed) this.later(projectId);
    return counts;
  }

  /** A sync a few seconds from now (one waiting is moved back). */
  private later(projectId: string): void {
    clearTimeout(this.soon.get(projectId));
    const t = setTimeout(() => {
      this.soon.delete(projectId);
      if (this.data.projects[projectId]) void this.sync(projectId).catch(() => undefined);
    }, this.deps.soonMs ?? SOON_MS);
    t.unref?.();
    this.soon.set(projectId, t);
  }

  // ------------------------------------------------------------------ one key on both sides

  /**
   * Once after connecting: the board's new keys start like the tracker's (RAT, the Linear team's or
   * Jira project's key), so a task made here reads like one made there. Tasks keep the keys they
   * have; one already taken by another board, or one keys here can't be (Jira's longer than ten,
   * with an underscore), leaves the board's own.
   */
  private followPrefix(projectId: string, e: Entry): void {
    try {
      if (/^[A-Z][A-Z0-9]{1,9}$/.test(e.teamKey) && this.deps.board.keysFor(projectId).prefix !== e.teamKey) this.deps.board.setPrefix(projectId, e.teamKey, 10);
    } catch {
      // Another board's keys start with it: this board keeps its own; numbers still match.
    }
    const now = this.data.projects[projectId];
    if (now) this.put(projectId, { ...now, keys: true });
  }

  /**
   * A linked task takes its issue's number there (RAT-163 here as in Linear; its old key stays an
   * alias, so links to it still open it), but only when that key is free: no other task here has
   * it now or had it before. Matching keys is nice to have; a key that once named one task and
   * then names another (an old "@RAT-163" in a chat opening the wrong task) is a bug. So a task here
   * never makes way: the linked one keeps its own key, and its tracker key shows on its page.
   * Only on the repo's own board (a board of several repos numbers its own way).
   */
  private matchKeys(projectId: string, e: Entry): void {
    const board = this.deps.board;
    const { prefix } = board.keysFor(projectId);
    for (const issue of board.list()) {
      if (issue.projectId !== projectId || boardOf(issue) !== projectId || issue.link?.provider !== e.provider) continue;
      const n = trackerNumber(issue.link.key);
      if (!n || issue.key === `${prefix}-${n}`) continue;
      if (board.numberFree(issue.id, n)) board.renumber(issue.id, n);
    }
  }

  // ------------------------------------------------------------------ a team board (several Macs syncing it)

  /** Sync on a team board: links come from teammates, and a task new there goes through a claim. */
  useTeam(team: SyncTeam | undefined): void {
    this.team = team;
    team?.onChange((c) => {
      if (!('tracker' in c.won) || this.team !== team) return;
      const issue = this.deps.board.get(c.issue.id);
      if (!issue) return;
      const word = team.trackerOf(issue.id);
      if (!isLinkWord(word)) return;
      // Connected here: only links into the same team there. Not connected: the link still shows on the task.
      const e = this.data.projects[issue.projectId];
      if (e && e.provider !== word.provider) return;
      this.adoptTeamLinks(issue.projectId, word.provider, e?.teamId);
      this.settleTwins(issue.projectId, word.provider);
      if (e) this.matchKeys(issue.projectId, e);
      this.publish(issue.projectId);
    });
  }

  /**
   * Tasks a teammate linked (or sent) take the same link here. What this Mac knew of the issue's
   * fields is taken as agreed now: what changes later on either side syncs from there.
   */
  private adoptTeamLinks(projectId: string, provider: SyncProvider, teamId: string | undefined): void {
    const team = this.team;
    if (!team) return;
    for (const issue of this.deps.board.list()) {
      if (issue.projectId !== projectId || issue.private) continue;
      const word = team.trackerOf(issue.id);
      if (!isLinkWord(word) || word.provider !== provider) continue;
      if (teamId && word.team && word.team !== teamId) continue;
      if (issue.link?.provider === provider && issue.link.id === word.id) continue;
      const prints = printsOf(this.fields(issue, provider));
      const there = word.team ?? teamId;
      this.deps.board.setLink(issue.id, { provider, ...(there ? { team: there } : {}), id: word.id, key: word.key, url: word.url, local: prints, remote: prints });
    }
  }

  /**
   * Two tasks linked to one issue there (two teammates' Macs brought it over, or one sent a task while
   * another brought its issue over): one stays, the same one on every Mac, and the other goes. The one
   * someone works on stays first, then the one with more said on it, then one made here over one
   * brought by sync, then the older, then the lower id. A task someone works on (on any Mac of the
   * team), or with comments, is never removed.
   */
  private settleTwins(projectId: string, provider: SyncProvider): void {
    if (!this.team) return;
    const byRemote = new Map<string, Issue[]>();
    for (const issue of this.deps.board.list()) {
      if (issue.projectId !== projectId || issue.link?.provider !== provider) continue;
      byRemote.set(issue.link.id, [...(byRemote.get(issue.link.id) ?? []), issue]);
    }
    for (const twins of byRemote.values()) {
      if (twins.length < 2) continue;
      const busy = (i: Issue): boolean => this.team?.busy?.(i.id) ?? false;
      const said = (i: Issue): number => i.activity.filter((a) => a.kind === 'comment' || a.kind === 'note').length;
      const order = [...twins].sort((a, b) => Number(busy(b)) - Number(busy(a)) || said(b) - said(a) || Number(a.origin === 'sync') - Number(b.origin === 'sync') || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const loser of order.slice(1)) {
        if (loser.origin !== 'sync' || busy(loser) || said(loser) || loser.worktrees.length || this.team.workingOn?.(loser.id).length || loser.private || !this.team.teamedTask(loser.id)) continue;
        this.deps.board.remove(loser.id);
      }
    }
  }

  /**
   * Whether this Mac sends a task new here to the tracker now. A task only here: yes. A team task:
   * only once this Mac's claim to send it has gone round (the team's last word on every Mac), so two
   * teammates syncing the same board never both send it.
   */
  private maySend(issue: Issue, e: Entry): 'send' | 'claimed' | 'wait' {
    const team = this.team;
    if (!team?.teamedTask(issue.id)) return 'send';
    const word = team.trackerOf(issue.id);
    // Linked by a teammate (taken here at the start of the next sync), maybe into another team there: never sent again.
    if (isLinkWord(word)) return 'wait';
    const mine = word?.provider === e.provider && (word.team ?? e.teamId) === e.teamId;
    const ours = word?.claim === team.self && (team.claimedHere?.(issue.id, word.at) ?? true);
    if (word && mine && ours) return 'send';
    if (word && !ours && Math.abs(this.now() - word.at) < CLAIM_MS) return 'wait';
    team.claimTracker(issue.id, { provider: e.provider, team: e.teamId, claim: team.self, at: this.now() });
    return 'claimed';
  }

  /** One task's part of a sync: a problem with it alone is counted and the rest go on; losing the tracker stops the sync. */
  private each(counts: { failed: number }, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      if (err instanceof SyncError && err.code !== 'remote') throw err;
      counts.failed++;
    }
  }

  private async eachAsync(counts: { failed: number }, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      if (err instanceof SyncError && err.code !== 'remote') throw err;
      counts.failed++;
    }
  }

  private byRemote(projectId: string, provider: SyncProvider, remoteId: string): Issue | undefined {
    return this.deps.board.list().find((i) => i.projectId === projectId && i.link?.provider === provider && i.link.id === remoteId);
  }

  private actor(e: Entry): Actor {
    return { kind: 'person', id: `sync:${e.provider}`, name: PROVIDER_INFO[e.provider].label };
  }

  /** The parent's id in the tracker, when it's linked there too. */
  private parentThere(issue: Issue, provider: SyncProvider): string | undefined {
    const parent = issue.parent ? this.deps.board.get(issue.parent) : undefined;
    return parent?.link?.provider === provider ? parent.link.id : undefined;
  }

  private fields(issue: Issue, provider: SyncProvider): IssueFields {
    return fieldsOf(issue, this.parentThere(issue, provider));
  }

  /** An issue new there becomes a task here (its parent comes with the merge after). */
  private bringOver(projectId: string, e: Entry, remote: RemoteIssue): void {
    const by = this.actor(e);
    const issue = this.deps.board.create(
      {
        projectId,
        title: remote.title.trim() || 'Untitled task',
        status: remote.status,
        priority: remote.priority,
        labels: remote.labels,
        ...(remote.estimate ? { estimate: Math.max(1, Math.round(remote.estimate)) } : {}),
        ...(remote.due ? { due: remote.due } : {}),
        // Its number there when that key is free here (on the repo's own board), so it never has another first.
        ...(trackerNumber(remote.key) && this.deps.board.keysFor(projectId).prefix === e.teamKey ? { number: trackerNumber(remote.key)! } : {}),
        brief: markdownToBrief(remote.description),
      },
      by,
      'sync',
    );
    // Its parent isn't known here yet: the merge brings it in.
    this.deps.board.setLink(issue.id, { provider: e.provider, team: e.teamId, id: remote.id, key: remote.key, url: remote.url, local: printsOf(this.fields(issue, e.provider)), remote: { ...printsOf(remote), parent: '' } }, `linked this to ${PROVIDER_INFO[e.provider].label} ${remote.key}`);
  }

  /** Remember which tasks are a teammate's to send (they stay so when the network is off, or the team over). */
  private noteTheirs(projectId: string): void {
    const e = this.data.projects[projectId];
    if (!e || !this.team?.theirsToSend) return;
    const here = this.deps.board.list().filter((i) => i.projectId === projectId && !i.link);
    const kept = new Set(e.theirs);
    const theirs = here.filter((i) => kept.has(i.id) || this.team!.theirsToSend!(i)).map((i) => i.id);
    if (theirs.length !== kept.size || theirs.some((id) => !kept.has(id))) this.put(projectId, { ...e, theirs });
  }

  /** Tasks here to send over: made since connecting (or open ones from before, when asked), parents first. */
  private toSend(projectId: string, e: Entry): Issue[] {
    const board = this.deps.board;
    const ready = board.list().filter((i) => i.projectId === projectId && !i.link && !isArchived(i) && !i.drafting && !i.private && !e.theirs?.includes(i.id) && (i.createdAt >= e.connectedAt || (e.pushExisting && isOpen(i.status))));
    const depth = (i: Issue): number => {
      let n = 0;
      for (let at = i.parent; at && n < 50; n++) at = board.get(at)?.parent;
      return n;
    };
    return ready.sort((a, b) => depth(a) - depth(b) || a.number - b.number);
  }

  private async send(provider: Provider, e: Entry, issue: Issue, counts: { created: number }): Promise<void> {
    const fresh = this.deps.board.get(issue.id);
    if (!fresh || fresh.link) return;
    const fields = this.fields(fresh, e.provider);
    const remote = await provider.create(e.teamId, fields);
    const now = this.deps.board.get(issue.id);
    if (!now) return;
    this.deps.board.setLink(now.id, { provider: e.provider, team: e.teamId, id: remote.id, key: remote.key, url: remote.url, local: printsOf(fields), remote: printsOf(remote) }, `linked this to ${PROVIDER_INFO[e.provider].label} ${remote.key}`);
    counts.created++;
  }

  /**
   * One linked task and its issue there (`remote` undefined: unchanged there since the last sync):
   * each field goes the way it changed, the newer side winning when both changed it.
   */
  private async merge(provider: Provider, e: Entry, issue: Issue, remote: RemoteIssue | undefined, counts: { pulled: number; pushed: number }): Promise<void> {
    const link = issue.link!;
    const local = printsOf(this.fields(issue, e.provider));
    const there = remote ? printsOf(remote) : link.remote;
    const toHere: SyncedField[] = [];
    const toThere: SyncedField[] = [];
    for (const f of SYNCED) {
      const changedHere = local[f] !== link.local[f];
      const changedThere = there[f] !== link.remote[f];
      // Both sides already say the same: nothing to send either way (the link catches up below).
      if (local[f] === there[f]) continue;
      if (changedThere && (!changedHere || (remote && remote.updatedAt >= issue.updatedAt))) toHere.push(f);
      else if (changedHere) toThere.push(f);
    }
    if (remote && toHere.length) {
      this.apply(issue, remote, toHere, e);
      counts.pulled++;
    }
    let after = remote;
    if (toThere.length) {
      const all = this.fields(this.deps.board.need(issue.id), e.provider);
      const patch = Object.fromEntries(toThere.map((f) => [f, all[f]])) as Partial<IssueFields>;
      after = await provider.update(e.teamId, link.id, patch);
      counts.pushed++;
    }
    if (!toHere.length && !toThere.length && !remote) return;
    const now = this.deps.board.get(issue.id);
    if (!now?.link) return;
    // Agreed again: both sides as they are now.
    const prints = { local: printsOf(this.fields(now, e.provider)), remote: after ? printsOf(after) : link.remote };
    if (sameLink(now.link, { ...now.link, ...prints, ...(after ? { key: after.key, url: after.url } : {}) })) return;
    this.deps.board.setLink(now.id, { ...now.link, ...prints, ...(after ? { key: after.key, url: after.url } : {}) });
  }

  /** The tracker's side of some fields, written here as the tracker (it shows in the activity). */
  private apply(issue: Issue, remote: RemoteIssue, fields: readonly SyncedField[], e: Entry): void {
    const board = this.deps.board;
    const by = this.actor(e);
    const patch: { -readonly [K in keyof IssuePatch]: IssuePatch[K] } = {};
    for (const f of fields) {
      if (f === 'title' && remote.title.trim()) patch.title = remote.title;
      if (f === 'status') patch.status = remote.status;
      if (f === 'priority') patch.priority = remote.priority;
      if (f === 'labels') patch.labels = remote.labels;
      if (f === 'estimate') patch.estimate = remote.estimate ? Math.min(100, Math.max(1, Math.round(remote.estimate))) : null;
      if (f === 'due') patch.due = remote.due ?? null;
    }
    if (Object.keys(patch).length) board.update(issue.id, patch, by);
    if (fields.includes('parent')) {
      const parent = remote.parent ? this.byRemote(issue.projectId, e.provider, remote.parent) : undefined;
      try {
        board.update(issue.id, { parent: parent?.id ?? null }, by);
      } catch {
        // A loop, or another project's: the parent stays as it is here.
      }
    }
    if (fields.includes('description')) {
      const brief = markdownToBrief(remote.description);
      for (const s of BRIEF_SECTIONS) {
        if ((brief[s] ?? '') !== (board.need(issue.id).brief[s] ?? '')) board.editBrief(issue.id, s, brief[s] ?? '', by, { reason: `changed in ${PROVIDER_INFO[e.provider].label}` });
      }
    }
  }

  // ------------------------------------------------------------------ autosync

  /** Autosync: every minute, and a few seconds after a change here to a project that syncs. */
  start(): void {
    const every = this.deps.autoMs ?? AUTO_MS;
    this.timer = setInterval(paced(every, () => this.deps.store.getState().powerSaving, () => void this.tick()), every);
    this.timer.unref?.();
    this.off = this.deps.store.onAction((a) => this.onAction(a));
    // Soon after starting: catch up on what changed while Beluga was closed.
    const first = setTimeout(() => void this.tick(), 5_000);
    first.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
    this.off?.();
    for (const t of this.soon.values()) clearTimeout(t);
    this.soon.clear();
  }

  /** Every project due for a sync (autosync on, and not waiting for a new key). */
  async tick(): Promise<void> {
    for (const [id, e] of Object.entries(this.data.projects)) {
      if (!e.auto || e.error?.code === 'auth' || this.running.has(id)) continue;
      await this.sync(id).catch(() => undefined);
    }
  }

  private onAction(a: Action): void {
    if (a.type !== 'board_issue') return;
    const issue = a.issue;
    const e = this.data.projects[issue.projectId];
    if (!e?.auto || e.error?.code === 'auth' || this.running.has(issue.projectId)) return;
    if (!this.wantsSync(issue, e)) return;
    clearTimeout(this.soon.get(issue.projectId));
    const t = setTimeout(() => {
      this.soon.delete(issue.projectId);
      void this.sync(issue.projectId).catch(() => undefined);
    }, this.deps.soonMs ?? SOON_MS);
    t.unref?.();
    this.soon.set(issue.projectId, t);
  }

  /** A change here the tracker doesn't have yet. */
  private wantsSync(issue: Issue, e: Entry): boolean {
    if (isArchived(issue) || issue.drafting) return false;
    if (!issue.link && (e.theirs?.includes(issue.id) || this.team?.theirsToSend?.(issue))) return false;
    if (!issue.link) return issue.createdAt >= e.connectedAt || (e.pushExisting && isOpen(issue.status));
    const local = printsOf(this.fields(issue, e.provider));
    return SYNCED.some((f) => local[f] !== issue.link!.local[f]);
  }

  /** Every sync running now has finished (tests). */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running.values()]);
  }

  /** The error codes that need you (a new key) rather than time. */
  static needsYou(code: SyncErrorCode | undefined): boolean {
    return code === 'auth';
  }
}

function sameLink(a: NonNullable<Issue['link']>, b: NonNullable<Issue['link']>): boolean {
  return a.key === b.key && a.url === b.url && SYNCED.every((f) => a.local[f] === b.local[f] && a.remote[f] === b.remote[f]);
}

const services = new WeakMap<object, TaskSync>();

export const attachSync = (session: object, service: TaskSync): void => void services.set(session, service);
export const detachSync = (session: object): void => void services.delete(session);

/** The session's task sync, or a clear error where there's none. */
export function syncOf(session: object): TaskSync {
  const service = services.get(session);
  if (!service) throw new Error('Syncing tasks needs the Beluga app (its daemon).');
  return service;
}
