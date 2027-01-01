import path from 'node:path';
import { z } from 'zod';
import type { AgentRef } from '../protocol.js';
import type { SentId } from '../shared/bring.js';
import { commitAll, tryGit } from '../workspaces/git.js';
import { GUID, changesetGuid, changesetHere } from '../workspaces/plastic-shelve.js';
import { branchWithSpace, pendingFiles, shareableBranch } from '../workspaces/plastic-tasks.js';
import { nameOfMark } from '../workspaces/store.js';
import type { Workspace } from '../workspaces/types.js';
import { currentAsker, currentMaker } from './client-context.js';
import { MoveTransfers, oncePerPackage } from './move-transfer.js';
import { withLegacyLinks } from './attachment-share.js';
import { type AgentDirs, type CargoFile, CargoFiles, type CargoBudget, MovedAttachments, type MovedAttachment, MovedSession, cargoBudget, landAttachments, landFiles, landOwn, landSession, mapStrings, packAttachments, packFolder, packOwn, packSession, relocate, withoutEnvValues } from './move-cargo.js';
import { attachmentsDir } from './attachments.js';
import { SCRATCH_DIR } from '../shared/scratch-dir.js';
import { LOCAL_AGENT_PREFIX, LOCAL_RUNTIME } from '../shared/local-endpoints.js';
import { redactTokens } from '../shared/steps.js';
import { isSecretPath } from './shares.js';
import type { StepRecord } from '../shared/steps.js';
import type { ThreadRecord } from '../shared/threads.js';
import { pathVariants } from '../agent/runtime/claude/claude-sessions.js';
import { type ScratchFile, applyWip, landScratch, packScratch, packWip } from './worktree-carry.js';
import { type PlanBranches } from './plans/move.js';
import { dropBranches, sendBranches, takeBranchAs, takeBranches } from './plans/move-git.js';
import { liveFrom } from './plans/progress.js';
import { receivedAt, rootCommit, sentIdOf } from './sent-projects.js';
import type { LogItem, Store } from './store.js';
import { familyHolds, familyIds } from './threads/family.js';
import type { WorkspaceController } from './workspace-controller.js';
import { CHATS_PROJECT } from '../workspaces/manager.js';

/**
 * Continue On (BLG-808): a worktree moves between your computers with its branch and its
 * conversation, each daemon's part. Your app runs it (src/machines/move.ts): check → pack here
 * (nothing committed unless you said so) → a new worktree there on that branch, its conversation
 * saved and handed to its agent with your next message, its .env asked about as for any new one →
 * the old one archived here, only once the new one is there.
 *
 * A conversation goes whole (BLG-1694): its agent's session (the next message resumes it), the files
 * of a chat's own folder, the pictures and pastes in its messages, its steps' details, and its
 * threads, each moved as a conversation of its own before the chat that started it (move.ts). What
 * can't go is counted, said in the chat, and the old copy is then kept, never swept.
 *
 * A Plastic task in pending changes mode has no branch of its own: its own pending files go as a
 * shelve on the Plastic server (version 6), with the changeset they were made on (number and GUID),
 * and a task in the same mode is made there and the shelve applied in it, then deleted. Nothing is
 * checked in. An older Beluga's versions 3 and 5 carry the files themselves.
 */

export interface WorktreeCheck {
  readonly name: string;
  readonly branch?: string;
  /** Files with changes not committed (the first few): asked about, never dropped. */
  readonly dirty: readonly string[];
  /** Its agent is at work now: it moves once that turn ends. */
  readonly busy: boolean;
  /** `sent`: the id its computers know it by, with no git address or where it can't be cloned (core/sent-projects.ts). None: Plastic. */
  readonly project: { readonly name: string; readonly origin?: string; readonly sent?: SentId };
  /** A chat with no worktree (BLG-1616): only its conversation and scratch folder go, as a chat (no project needed there). */
  readonly chat?: true;
  /** The conversations that go with it (BLG-1694), each moved before it: its threads, and a chat's other worktrees. */
  readonly with?: readonly string[];
}

/** Where a conversation was on the computer it left: its words and links are pointed at where it is now. */
interface MovedFrom {
  readonly id: string;
  /** The conversation's own folder, as every way it may be written. */
  readonly talk: readonly string[];
  /** Its worktree's folder, when that is another one. */
  readonly tree?: readonly string[];
  readonly pastes: string;
  /** That computer's own id: what its agent did there is this computer's agent's now. */
  readonly self: string;
}

export interface WorktreePackage {
  /** 2: it carries changes not committed or scratch files (an older Beluga there refuses it rather than drop them). 3: a pending changes task's, with `pending` (a Beluga that reads only 1 and 2 would make a task on the worked-on branch itself, whose agent checks in there). */
  /** 4: a chat with no worktree (BLG-1616), `chat` set and its branch ''. 5: a whole conversation (BLG-1694), with any of the fields from `from` on. An older Beluga would drop them. */
  /** 6: a pending changes task's with a shelve instead of the files (one that reads 3 or 5 would lay empty files). 7: a Straight to P task's (`pending.straight`; one that reads 6 would make a pending changes task of it). */
  readonly version: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** `baseCs`: a Plastic task's, the changeset of its base it began at (for "behind"), and its GUID (another server numbers it another way). */
  readonly ws: { readonly name: string; readonly branch: string; readonly othersFiles?: string; readonly agent?: AgentRef; readonly model?: string; readonly baseCs?: number; readonly baseGuid?: string; readonly effort?: Workspace['effort']; readonly named?: true };
  readonly history: readonly LogItem[];
  readonly git: PlanBranches;
  readonly project: { readonly name: string; readonly origin?: string };
  /** Its changes not committed: a binary patch on its branch, base64 (BLG-1413). */
  readonly wip?: string;
  /** Its .beluga/scratch files, newest first; `scratchLeft` stayed in its archive (too many or too big). */
  readonly scratch?: readonly ScratchFile[];
  readonly scratchLeft?: number;
  /**
   * A pending changes task's: the changeset its files were made on (and its GUID), its own pending
   * files as a list, and `shelve` holding them on the Plastic server (version 3: `data`, base64, none
   * for a deleted one); `left`: what stayed (secrets, `.beluga`); `straight`: a Straight to P task's, which goes on in a folder of its own. `ws.branch` is the branch it works on.
   */
  readonly pending?: { readonly cs: number; readonly guid?: string; readonly shelve?: number; readonly straight?: boolean; readonly left?: readonly string[]; readonly files: readonly { readonly path: string; readonly gone: boolean; readonly data?: string }[] };
  /** A chat with no worktree: it lands as a chat. */
  readonly chat?: true;
  readonly from?: MovedFrom;
  readonly session?: MovedSession;
  /** The files of the chat's own folder (its scratch folder is `scratch`). */
  readonly files?: readonly CargoFile[];
  /** The scratch folder of a chat that works in a worktree: the worktree's own is `scratch`. */
  readonly talkScratch?: readonly CargoFile[];
  /** Beluga's own files in the worktree that git ignores, besides its scratch folder. */
  readonly own?: readonly CargoFile[];
  readonly attachments?: readonly MovedAttachment[];
  readonly steps?: Readonly<Record<string, readonly StepRecord[]>>;
  /** A thread's record: linked again once the chat that started it lands. */
  readonly thread?: ThreadRecord;
  /** It was in the Archive there (a thread that ended), so it lands in the Archive. */
  readonly archived?: true;
  /** Files that stayed behind: secrets, links, and what is too big. */
  readonly filesLeft?: number;
}

/** A sent shelve the other computer never took is deleted here after this long (it deletes one it took itself). */
const SHELVE_KEEP_MS = 15 * 60_000;
const Guid = z.string().regex(GUID);

/** A git branch name, or a Plastic one ("/main/beluga-çiz"). */
const Branch = z
  .string()
  .max(250)
  .refine((b) => /^[\w./-]+$/.test(b) || shareableBranch(b));

const Thread = z
  .object({ parent: z.string().max(200), parentTitle: z.string().max(400), root: z.string().max(200), depth: z.number().int().min(1).max(100), task: z.string(), startedAt: z.number(), owed: z.array(z.string()).max(1_000) })
  .passthrough();

const Package = z
  .object({
    version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7)]),
    ws: z.object({ name: z.string().min(1).max(200), othersFiles: z.preprocess((v) => (v === undefined ? v : nameOfMark(v)), z.string().max(200).optional()), branch: z.union([Branch, z.literal('')]), agent: z.unknown().optional(), model: z.string().max(100).optional(), baseCs: z.number().int().min(0).optional(), baseGuid: Guid.optional(), effort: z.string().max(20).nullable().optional(), named: z.literal(true).optional() }),
    history: z.array(z.object({ id: z.string(), channel: z.string(), type: z.string() }).passthrough()).max(50_000),
    git: z.union([z.object({ branches: z.array(Branch).max(1), via: z.literal('origin') }), z.object({ branches: z.array(Branch).max(1), via: z.literal('bundle'), bundle: z.string() })]),
    project: z.object({ name: z.string(), origin: z.string().optional() }),
    wip: z.string().optional(),
    scratch: CargoFiles.optional(),
    scratchLeft: z.number().int().min(0).optional(),
    pending: z.object({ cs: z.number().int().min(0), guid: Guid.optional(), shelve: z.number().int().min(1).optional(), straight: z.boolean().optional(), left: z.array(z.string().max(1000)).max(1000).optional(), files: z.array(z.object({ path: z.string().min(1).max(1000), gone: z.boolean(), data: z.string().optional() })).max(100_000) }).optional(),
    chat: z.literal(true).optional(),
    from: z.object({ id: z.string().min(1).max(100), talk: z.array(z.string().min(2).max(2000)).min(1).max(8), tree: z.array(z.string().min(2).max(2000)).max(8).optional(), pastes: z.string().max(2000), self: z.string().max(200) }).optional(),
    session: MovedSession.optional(),
    files: CargoFiles.optional(),
    talkScratch: CargoFiles.optional(),
    own: CargoFiles.optional(),
    attachments: MovedAttachments.optional(),
    steps: z.record(z.string().max(300), z.array(z.object({ id: z.string() }).passthrough()).max(1_000)).optional(),
    thread: Thread.optional(),
    archived: z.literal(true).optional(),
    filesLeft: z.number().int().min(0).optional(),
  })
  .passthrough()
  // Only a chat goes without a branch.
  .refine((p) => p.chat === true || p.ws.branch !== '');

const WS = 'ws:';
/** A Plastic task with no branch of its own (pending changes, Straight to P): its pending work goes as a shelve. */
const shelved = (ws: Workspace): boolean => Boolean(ws.plasticTask && !ws.branch && ws.base);
const DIRTY_SHOWN = 8;
const GOES_ON = { resumes: 'Its agent goes on where it was, with your next message.', replays: 'Its agent here starts fresh: your next message takes this conversation along.' } as const;

/**
 * Did a local model answer last here? Then its session stays behind and the conversation is replayed:
 * Claude Code takes a resumed session's model from its transcript, and Anthropic has no such model.
 * Read from the messages, since a factory's older Beluga kept such a session as Claude's.
 */
function ranLocal(history: readonly LogItem[]): boolean {
  const last = [...history].reverse().find((l) => l.type === 'agent' && l.agent !== undefined);
  if (last?.type !== 'agent' || !last.agent) return false;
  return last.agent.runtime === LOCAL_RUNTIME || Boolean(last.agent.model?.startsWith(LOCAL_AGENT_PREFIX));
}

/** Characters of its steps' details that go along, newest runs first. */
const STEPS_MAX = 40 * 1024 * 1024;
/** A chat's own files when it lands as a worktree: beside the work, never in it. */
const CHAT_FILES = `${SCRATCH_DIR}/chat-files`;
/** Why the old copy of something that moved is kept (factory/residue.ts keeps what has a reason). */
const leftWhy = (n: number): string => `${n} file${n === 1 ? '' : 's'} of it could not move`;

/** A copy that lands: to run a command on (`made` hears it once its folder is there, and deletes it if the rest fails), or someone else's, to go on with (BLG-1768). */
export interface LandCopy {
  readonly made?: (id: string) => void;
  /** Whose the original is. It stays where it was, and the copy gets a branch of its own. */
  readonly of?: string;
}
const agentThere = (from: string, copy: LandCopy | undefined): string => (copy?.of ? `${copy.of}’s agent on ${from}` : `your agent on ${from}`);
const cameFrom = (from: string, copy: LandCopy | undefined): string => (copy?.of ? `A copy of ${copy.of}’s chat on ${from}, which stays there as it is. This one is yours` : `Continued here from ${from}`);

/** A package's scratch folders without files that hold secrets, by their names. */
function withoutSecretFiles(pkg: WorktreePackage): Pick<WorktreePackage, 'scratch' | 'talkScratch' | 'scratchLeft'> {
  const safe = <T extends { readonly path: string }>(files: readonly T[] | undefined): T[] => (files ?? []).filter((f) => !isSecretPath(f.path));
  const [scratch, talkScratch] = [safe(pkg.scratch), safe(pkg.talkScratch)];
  const left = (pkg.scratchLeft ?? 0) + (pkg.scratch?.length ?? 0) - scratch.length + (pkg.talkScratch?.length ?? 0) - talkScratch.length;
  return { scratch, talkScratch, ...(left ? { scratchLeft: left } : {}) } as Pick<WorktreePackage, 'scratch' | 'talkScratch' | 'scratchLeft'>;
}

export interface WorktreeMoverDeps {
  readonly store: Store;
  readonly controller: WorkspaceController;
  readonly now?: () => number;
}

/** The details of a conversation's steps, kept apart from it (core/step-book.ts, through the agent host). */
export interface StepsPort {
  stepsToMove(items: readonly LogItem[], max: number): { readonly steps: Readonly<Record<string, readonly StepRecord[]>>; readonly left: number };
  keepMoved(steps: Readonly<Record<string, readonly StepRecord[]>>): void;
}

/** What a move reads and writes outside the workspaces. */
export interface MoverPlaces {
  readonly steps?: StepsPort;
  /** The secret values a conversation's runs have (a factory's tokens and variables): never in a copy. */
  readonly secrets?: (channel: string) => readonly string[];
  /** Tests: these folders instead of yours. */
  readonly attachments?: string;
  readonly agents?: AgentDirs;
}

export class WorktreeMover {
  private readonly transfers: MoveTransfers;
  /** Set by whoever has them (handlers.ts): the mover is one per controller. */
  places: MoverPlaces = {};
  /** What could not go, by the workspace it stays in: said on it once the move is done. */
  private readonly stayed = new Map<string, number>();

  constructor(private readonly deps: WorktreeMoverDeps) {
    this.transfers = new MoveTransfers(deps.now);
  }

  /**
   * What moves: the conversation (`talk`), and the worktree whose branch and folder go with it
   * (`tree`). A worktree is both. A chat (BLG-1616: a Slack mention's chat on a factory) goes with
   * its own worktree (its agent's working folder), or alone when it has none.
   */
  private need(id: string): { readonly talk: Workspace; readonly tree?: Workspace } {
    const ws = this.deps.controller.manager.find(id);
    // A thread that ended is in the Archive: its conversation goes with the chat that started it, as a chat.
    if (ws?.archived && ws.thread) return { talk: ws };
    if (!ws || ws.archived) throw new Error('That worktree isn’t here any more');
    if (ws.kind === 'chat') {
      const tree = this.deps.controller.manager.primaryOf(ws);
      return tree ? { talk: ws, tree } : { talk: ws };
    }
    // In your main folder itself (B22-41) too: only its own files go, as a shelve; yours stay pending here.
    if (shelved(ws)) return { talk: ws, tree: ws };
    if (ws.kind !== 'worktree' || !ws.branch) throw new Error('Only a worktree (its own branch) continues on another computer');
    return { talk: ws, tree: ws };
  }

  /** What moves with a conversation, each a move of its own: the threads it started, and a chat's worktrees besides its first. */
  private goesWith(ws: Workspace): Workspace[] {
    const all = this.deps.store.getState().projects.flatMap((p) => p.workspaces);
    const threads = all.filter((w) => w.thread && !w.thread.parentGone && w.thread.parent === `${WS}${ws.id}`);
    return [...threads, ...(ws.kind === 'chat' && !ws.archived && ws.worktrees?.length ? this.deps.controller.manager.liveWorktreesOf(ws).slice(1) : [])];
  }

  async check(id: string): Promise<WorktreeCheck> {
    const { talk } = this.need(id);
    const more = this.goesWith(talk).map((w) => w.id);
    return { ...(await this.checkOne(id)), ...(more.length ? { with: more } : {}) };
  }

  private async checkOne(id: string): Promise<WorktreeCheck> {
    const { talk, tree: ws } = this.need(id);
    const busy = this.busy(talk.id) || (ws !== undefined && ws !== talk && this.busy(ws.id));
    if (!ws) return { name: talk.name, dirty: [], busy, project: { name: talk.name }, chat: true };
    // A Plastic task: what isn't checked in yet. A pending changes task's pending files go along as they are.
    const dirty = shelved(ws) ? [] : ws.plasticTask ? (await pendingFiles(this.deps.controller.manager.cm, ws.path)).map((f) => f.path) : ((await tryGit(ws.path, ['--no-optional-locks', 'status', '--porcelain'])) ?? '').split('\n').filter(Boolean).map((l) => l.slice(3));
    return { name: ws.name, branch: ws.branch ?? ws.base!, dirty: dirty.slice(0, DIRTY_SHOWN).concat(dirty.length > DIRTY_SHOWN ? [`${dirty.length - DIRTY_SHOWN} more`] : []), busy, project: await this.project(ws) };
  }

  /**
   * Packed to go: its branch sent where the other side can fetch it, its conversation, its scratch
   * folder. Changes not committed go along as they are (BLG-1413), or are committed first with `commit`.
   */
  async packOut(id: string, opts: { readonly commit?: boolean; readonly to: string; readonly snapshot?: boolean; readonly noPush?: boolean; readonly whole?: boolean }): Promise<{ readonly token: string; readonly chunks: number }> {
    const { talk, tree: ws } = this.need(id);
    // A snapshot (run_there) copies it as it is now, its agent still at work; nothing is committed for it.
    if (opts.snapshot && opts.commit) throw new Error('A copy to run a command on is never committed first');
    if (!opts.snapshot && (await this.checkOne(id)).busy) throw new Error(`Its agent, or a thread of it, is at work: let it finish its turn, then continue it on ${opts.to}`);
    if (!ws) {
      return this.transfers.send(await (opts.snapshot ? this.chatCopy(talk) : this.chatPackage(talk)), 'This chat');
    }
    const plastic = ws.plasticTask ? this.deps.controller.manager.cm : undefined;
    if (plastic && !shareableBranch(ws.branch ?? ws.base!)) throw new Error(branchWithSpace(ws.branch ?? ws.base!));
    const c = await this.checkOne(id);
    if (shelved(ws)) return this.transfers.send(await this.pendingPackage(ws, c.project, opts.to, talk), 'This task');
    const message = `Work in progress, before continuing on ${opts.to}`;
    // A Plastic task's can't go as a patch: they are checked in to its branch, and the other computer takes them from the server.
    if (c.dirty.length && plastic && !opts.commit) throw new Error(`It has changes not committed (${c.dirty.join(', ')})`);
    // Through the manager: what came along as the task started stays out of it (workspaces/carried.ts).
    if (c.dirty.length && opts.commit) await (plastic || ws.carried ? this.deps.controller.manager.commitAll(ws.id, message, { orAsBeluga: true }) : commitAll(ws.path, message, { orAsBeluga: true }));
    // After a commit too: files that came along stay uncommitted, and go as they are (a Plastic task's never go as a patch).
    const wip = c.dirty.length && !plastic ? await packWip(ws.path) : undefined;
    // A copy to run a command on takes the newest scratch files only, and nothing of the conversation's own.
    const whole = opts.snapshot ? undefined : await this.whole(talk, ws);
    const scratch = whole ?? packScratch(ws.path);
    // The worktree's project, never the chat's: a chat of no project is in Chats, which has no folder.
    const root = this.deps.store.getState().projects.find((p) => p.workspaces.some((w) => w.id === ws.id))?.root || ws.projectRoot;
    // `noPush` (a copy to run a command on): its commits go over the link, never to origin. `whole`: the project there has no origin.
    const git = await sendBranches(root, [ws.branch!], plastic, { noPush: opts.noPush === true, whole: opts.whole === true });
    if (!git) throw new Error(`Its branch ${ws.branch} isn’t here`);
    const carries = Boolean(wip || scratch.files.length);
    const pkg: WorktreePackage = {
      version: whole ? 5 : carries ? 2 : 1,
      ws: { ...this.about(ws, talk), branch: ws.branch!, ...(ws.plasticTask ? await this.baseOf(ws) : {}) },
      history: whole?.history ?? this.history(talk.id),
      git,
      project: c.project,
      ...(wip ? { wip } : {}),
      ...(scratch.files.length ? { scratch: scratch.files } : {}),
      ...(scratch.left ? { scratchLeft: scratch.left } : {}),
      ...whole?.more,
    };
    return this.transfers.send(pkg, 'This worktree');
  }

  /**
   * A copy for someone who may see it (BLG-1768): its conversation, branch, changes not committed and
   * files, as they are now. Nothing here changes: nothing is committed, pushed or archived. The taker's
   * own agent and model run it, and its threads stay here. While its agent works, the session is
   * half a turn, so the copy gets the conversation instead. It goes to another person: files that hold
   * secrets stay, and the keys and tokens its runs had are taken out of what was said.
   */
  async copyOut(id: string): Promise<{ readonly token: string; readonly chunks: number; readonly project: WorktreeCheck['project']; readonly chat?: true }> {
    const { talk, tree: ws } = this.need(id);
    if (ws && (ws.plasticTask || shelved(ws))) throw new Error('A Plastic task can’t be copied to another computer yet. Its owner can continue it there');
    const check = await this.checkOne(id);
    const secrets = this.places.secrets?.(`${WS}${talk.id}`) ?? [];
    const redact = (text: string): string => redactTokens(secrets.reduce((t, v) => t.split(v).join('[secret]'), text));
    const whole = await this.whole(talk, ws, redact);
    const base = ws ? await this.copyOfTree(ws, talk, whole, check.project) : await this.chatPackage(talk, whole);
    const { session, thread: _thread, archived: _archived, ...rest } = base;
    const { agent: _agent, model: _model, effort: _effort, ...about } = base.ws;
    const pkg: WorktreePackage = { ...rest, ws: about, history: JSON.parse(redact(JSON.stringify(base.history))) as LogItem[], ...withoutSecretFiles(base), ...(session && !check.busy ? { session } : {}) };
    return { ...(await this.transfers.send(pkg, ws ? 'This worktree' : 'This chat')), project: check.project, ...(ws ? {} : { chat: true as const }) };
  }

  private async copyOfTree(ws: Workspace, talk: Workspace, whole: Awaited<ReturnType<WorktreeMover['whole']>>, project: WorktreeCheck['project']): Promise<WorktreePackage> {
    const root = this.deps.store.getState().projects.find((p) => p.workspaces.some((w) => w.id === ws.id))?.root || ws.projectRoot;
    const git = await sendBranches(root, [ws.branch!], undefined, { noPush: true });
    if (!git) throw new Error(`Its branch ${ws.branch} isn’t here`);
    const wip = await packWip(ws.path, isSecretPath);
    return {
      version: 5,
      ws: { ...this.about(ws, talk), branch: ws.branch! },
      history: whole.history,
      git,
      project,
      ...(wip ? { wip } : {}),
      ...(whole.files.length ? { scratch: whole.files } : {}),
      ...(whole.left ? { scratchLeft: whole.left } : {}),
      ...whole.more,
    };
  }

  /** Its name and what it runs on. `talk`: the conversation, whose agent it is. */
  private about(ws: Workspace, talk: Workspace): Omit<WorktreePackage['ws'], 'branch' | 'baseCs'> {
    const { agent = ws.agent, model = ws.model, effort = ws.effort } = talk;
    // Whose files they are goes along: its people, and its chat's, stay here.
    const othersFiles = ws.othersFiles ?? talk.othersFiles;
    return { ...(othersFiles ? { othersFiles: othersFiles.slice(0, 200) } : {}), name: ws.name, ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...(ws.nameSetByUser ? { named: true } : {}) };
  }

  /** All of a conversation besides its branch: its words, its scratch folders, and `more` (the version 5 fields). */
  private async whole(talk: Workspace, tree?: Workspace, redact: (text: string) => string = (t) => t): Promise<{ readonly history: readonly LogItem[]; readonly files: readonly CargoFile[]; readonly left: number; readonly more: Partial<WorktreePackage> }> {
    const { manager } = this.deps.controller;
    const at = tree ?? talk;
    const apart = tree !== undefined && tree.id !== talk.id;
    const history = this.history(talk.id);
    const noEnv = await withoutEnvValues([...new Set([at.path, ...(manager.ownsFolder?.(talk) ? [talk.path] : [])])]);
    const clean = (text: string): string => redact(noEnv(text));
    const budget: CargoBudget = cargoBudget();
    // The session first: without it the agent only gets a replay. Then what the messages show, then files.
    const sessionId = talk.sessionId ?? talk.forkFromSession;
    const session = sessionId && !ranLocal(history) ? await packSession({ id: sessionId, ...(talk.sessionRuntime ? { runtime: talk.sessionRuntime } : {}), dir: talk.sessionDir ?? at.path }, clean, budget, this.places.agents) : undefined;
    const attachments = packAttachments(history, budget, this.places.attachments);
    const scratch = this.scratchOf(at.path, budget);
    const talkScratch = apart ? this.scratchOf(talk.path, budget) : undefined;
    const files = manager.ownsFolder?.(talk) ? packFolder(talk.path, budget) : undefined;
    const own = tree && !tree.plasticTask ? await packOwn(tree.path, budget) : undefined;
    const steps = this.places.steps?.stepsToMove(history, STEPS_MAX);
    const left = attachments.left + (talkScratch?.left ?? 0) + (files?.left ?? 0) + (own?.left ?? 0);
    const stays = left + scratch.left;
    if (stays) this.stayed.set(talk.id, stays);
    else this.stayed.delete(talk.id);
    return {
      history,
      files: scratch.files,
      left: scratch.left,
      more: {
        from: { id: talk.id, talk: pathVariants(talk.path), ...(apart ? { tree: pathVariants(tree.path) } : {}), pastes: path.join(this.places.attachments ?? attachmentsDir(), 'pastes'), self: this.deps.store.getState().selfId },
        ...(session ? { session } : {}),
        ...(attachments.files.length ? { attachments: attachments.files } : {}),
        ...(talkScratch?.files.length ? { talkScratch: talkScratch.files } : {}),
        ...(own?.files.length ? { own: own.files } : {}),
        ...(files?.files.length ? { files: files.files } : {}),
        ...(steps && Object.keys(steps.steps).length ? { steps: JSON.parse(clean(JSON.stringify(steps.steps))) as WorktreePackage['steps'] } : {}),
        ...(talk.thread ? { thread: talk.thread } : {}),
        ...(talk.archived ? { archived: true as const } : {}),
        ...(left ? { filesLeft: left } : {}),
      },
    };
  }

  private scratchOf(dir: string, budget: CargoBudget): { readonly files: ScratchFile[]; readonly left: number } {
    const got = packScratch(dir, budget);
    budget.files -= got.files.length;
    budget.bytes -= got.files.reduce((n, f) => n + Math.floor((f.data.length * 3) / 4), 0);
    return got;
  }

  /** What did not go, in words for the new chat (none: ''). */
  private leftWords(pkg: WorktreePackage, from: string): string {
    const n = (pkg.scratchLeft ?? 0) + (pkg.filesLeft ?? 0);
    return n ? ` ${n} file${n === 1 ? '' : 's'} (secrets, links or too big) stayed in its archive on ${from}.` : '';
  }

  /** The conversation's own things put in place for `ws` here → its words, pointed at where they are now. */
  private landWhole(pkg: WorktreePackage, ws: Workspace, threads: Readonly<Record<string, string>>): { readonly history: readonly LogItem[]; readonly resumes: boolean } {
    const at = pkg.from;
    if (!at) return { history: pkg.history, resumes: false };
    const m = this.deps.controller.manager;
    const dir = this.places.attachments ?? attachmentsDir();
    const scratch = path.join(ws.path, SCRATCH_DIR);
    const apart = at.tree !== undefined;
    // A chat that worked in a worktree lands as that worktree: its own files go beside the work.
    const filesAt = apart ? path.join(ws.path, ...CHAT_FILES.split('/')) : ws.path;
    if (pkg.own) landOwn(ws.path, pkg.own);
    if (pkg.files) landFiles(filesAt, pkg.files);
    if (pkg.talkScratch) landFiles(scratch, pkg.talkScratch, false);
    const names = pkg.attachments ? landAttachments(pkg.attachments, dir) : new Map<string, string>();
    const session = pkg.session && !ranLocal(pkg.history) && landSession(pkg.session, ws.path, this.places.agents) ? pkg.session : undefined;
    const wasIn = (at.tree ?? at.talk)[0]!;
    if (session) m.sessionMovedHere(ws.id, session, ws.path, wasIn);
    if (pkg.steps) this.places.steps?.keepMoved(pkg.steps);
    if (pkg.thread) m.setThread(ws.id, { ...pkg.thread, owed: [], parentGone: true });
    const inScratch = (d: string): string => `${d}${d.includes('\\') ? '\\' : '/'}${SCRATCH_DIR.split('/').join(d.includes('\\') ? '\\' : '/')}`;
    const move = relocate({
      folders: [
        ...(at.tree ?? []).map((d) => [d, ws.path] as const),
        ...at.talk.map((d) => [inScratch(d), scratch] as const),
        // A folder of yours it only read stays what it is: it did not move.
        ...(apart && !pkg.files ? [] : at.talk.map((d) => [d, filesAt] as const)),
      ],
      ids: [[at.id, ws.id], ...Object.entries(threads)],
      attachments: names,
      self: this.deps.store.getState().selfId,
      pastes: [at.pastes, path.join(dir, 'pastes')],
    });
    const self = this.deps.store.getState().selfId;
    const mine = (who: unknown): unknown => (at.self && self && who === at.self ? self : who);
    const history = pkg.history.map((l) => {
      const item = mapStrings(l, move) as LogItem & { readonly from?: string; readonly owner?: string; readonly requester?: string };
      return { ...item, ...(item.from !== undefined ? { from: mine(item.from) } : {}), ...(item.owner !== undefined ? { owner: mine(item.owner) } : {}), ...(item.requester !== undefined ? { requester: mine(item.requester) } : {}) } as LogItem;
    });
    return { history, resumes: session !== undefined };
  }

  /** The threads that came before it are its again: only ones that just came from `from`, and that named it. */
  private adoptThreads(pkg: WorktreePackage, ws: Workspace, threads: Readonly<Record<string, string>>): void {
    const was = pkg.from && `${WS}${pkg.from.id}`;
    const now = `${WS}${ws.id}`;
    for (const id of Object.values(threads)) {
      const kid = this.deps.controller.manager.find(id);
      if (!was || !kid?.thread || !kid.continuedFrom) continue;
      const mine = kid.thread.parent === was && kid.thread.parentGone;
      if (!mine && kid.thread.root !== was) continue;
      const { parentGone, ...thread } = kid.thread;
      this.deps.controller.manager.setThread(id, { ...thread, ...(mine ? { parent: now } : parentGone ? { parentGone } : {}), ...(thread.root === was ? { root: now } : {}) });
    }
  }

  /** A chat with no worktree: its conversation and its scratch folder (BLG-1616). */
  private async chatPackage(chat: Workspace, scratch?: Awaited<ReturnType<WorktreeMover['whole']>>): Promise<WorktreePackage> {
    scratch ??= await this.whole(chat);
    return {
      version: 5,
      chat: true,
      ws: { ...this.about(chat, chat), branch: '' },
      history: scratch.history,
      git: { branches: [], via: 'origin' },
      project: { name: chat.name },
      ...(scratch.files.length ? { scratch: scratch.files } : {}),
      ...(scratch.left ? { scratchLeft: scratch.left } : {}),
      ...scratch.more,
    };
  }

  /** A chat with no worktree, to run a command on: its own files and scratch folder, nothing of the conversation. */
  private chatCopy(chat: Workspace): WorktreePackage {
    const budget = cargoBudget();
    const scratch = this.scratchOf(chat.path, budget);
    // A folder of yours it was opened in stays yours: only a folder Beluga made for it goes.
    const own = this.deps.controller.manager.ownsFolder?.(chat) ? packFolder(chat.path, budget) : undefined;
    return {
      version: 5,
      chat: true,
      ws: { ...this.about(chat, chat), branch: '' },
      history: [],
      git: { branches: [], via: 'origin' },
      project: { name: chat.name },
      from: { id: chat.id, talk: pathVariants(chat.path), pastes: path.join(this.places.attachments ?? attachmentsDir(), 'pastes'), self: this.deps.store.getState().selfId },
      ...(scratch.files.length ? { scratch: scratch.files } : {}),
      ...(scratch.left ? { scratchLeft: scratch.left } : {}),
      ...(own?.files.length ? { files: own.files } : {}),
      ...(own?.left ? { filesLeft: own.left } : {}),
    };
  }

  /** A pending changes task's package: its own pending files (not yours in the main folder, nor what still is as it came, nor a secret) as a shelve, and its whole conversation. */
  private async pendingPackage(ws: Workspace, project: WorktreeCheck['project'], to: string, talk: Workspace): Promise<WorktreePackage> {
    const m = this.deps.controller.manager;
    const shelved = await m.shelveTask(ws.id, `${ws.name} continued on ${to}`);
    if (shelved.id !== undefined) setTimeout(() => void m.dropShelve(shelved.root, shelved.id!), SHELVE_KEEP_MS).unref?.();
    const scratch = await this.whole(talk, ws);
    return {
      version: ws.landOnBase ? 7 : 6,
      ws: { ...this.about(ws, talk), branch: ws.base! },
      history: scratch.history,
      git: { branches: [], via: 'origin' },
      project,
      pending: { cs: shelved.cs, ...(shelved.guid ? { guid: shelved.guid } : {}), ...(shelved.id !== undefined ? { shelve: shelved.id } : {}), ...(shelved.left.length ? { left: shelved.left } : {}), ...(ws.landOnBase ? { straight: true } : {}), files: shelved.files },
      ...(scratch.files.length ? { scratch: scratch.files } : {}),
      ...(scratch.left ? { scratchLeft: scratch.left } : {}),
      ...scratch.more,
    };
  }

  /** A Plastic task's base changeset, with its GUID. */
  private async baseOf(ws: Workspace): Promise<{ readonly baseCs: number; readonly baseGuid?: string }> {
    const baseCs = ws.plasticTask!.baseCs;
    const baseGuid = await changesetGuid(this.deps.controller.manager.cm, ws.path, baseCs);
    return { baseCs, ...(baseGuid ? { baseGuid } : {}) };
  }

  /** A package that isn't a worktree's own (factory/warm-copies.ts), over the same pieces. */
  sendPackage = (pkg: unknown, what: string): { readonly token: string; readonly chunks: number } => this.transfers.send(pkg, what);
  takePackage = (token: string): unknown => this.transfers.take(token);
  chunk = (token: string, n: number): string => this.transfers.chunk(token, n);
  receive = (token: string, n: number, total: number, data: string): void => this.transfers.receive(token, n, total, data);

  private readonly once = oncePerPackage<string>();

  /** `landPackage` (below), and never twice for one package. */
  landIn(token: string, projectId: string, from: string, threads: Readonly<Record<string, string>> = {}, copy?: LandCopy): Promise<string> {
    return this.once(token, () => this.landPackage(token, projectId, from, threads, copy));
  }

  /**
   * A worktree here on its branch, in `projectId`: its conversation saved (its agent gets it with
   * your next message), its .env copied from this project's folder as for any new one. → its id.
   * `threads`: the ones that came before it, by their ids there → here. `copy`: a copy of someone's, on a branch of its own.
   */
  private async landPackage(token: string, projectId: string, from: string, threads: Readonly<Record<string, string>>, copy?: LandCopy): Promise<string> {
    const parsed = Package.safeParse(this.transfers.take(token));
    if (!parsed.success) throw new Error('What came over isn’t a worktree this Beluga can read (update Beluga on both computers)');
    const pkg = parsed.data as unknown as WorktreePackage;
    if (pkg.chat) return this.landChat(pkg, from, threads, copy);
    const m = this.deps.controller.manager;
    const project = this.deps.store.getState().projects.find((p) => p.id === projectId && p.root);
    if (!project) throw new Error('That project isn’t here');
    // A Plastic project's branch is on its server: only checked, and the folder made here takes it over. A pending changes task has none.
    const kept: string[] = [];
    const branch = copy?.of ? await m.freeBranchName(project.root, pkg.ws.name) : pkg.ws.branch;
    if (copy?.of) await takeBranchAs(project.root, pkg.git, branch);
    const made = pkg.pending ? [] : copy?.of ? [branch] : await takeBranches(project.root, pkg.git, { force: true, kept, ...(project.plastic?.native ? { cm: m.cm } : {}) });
    const shelve = pkg.pending?.shelve;
    try {
      // On a factory (BLG-1536): the member who moved it owns it there (their link says who, never the caller).
      const asker = currentMaker();
      const othersFiles = pkg.ws.othersFiles ?? copy?.of;
      const extra = { continuedFrom: from, ...(othersFiles ? { othersFiles } : {}), carryFrom: agentThere(from, copy), ...(asker ? { askedBy: asker } : {}), ...(pkg.ws.agent ? { agent: pkg.ws.agent as AgentRef } : {}), ...(pkg.ws.model ? { model: pkg.ws.model } : {}), ...(pkg.ws.effort !== undefined ? { effort: pkg.ws.effort } : {}), ...(pkg.ws.named ? { name: pkg.ws.name, nameSetByUser: true } : {}) };
      const sent = pkg.pending ? new Map(pkg.pending.files.map((f) => [f.path, f.data ?? ''])) : undefined;
      // The changesets by GUID first: a replicated server numbers them its own way.
      const ws =
        pkg.pending && sent
          ? await m.takePendingTask(projectId, pkg.ws.name, { base: pkg.ws.branch, cs: await changesetHere(m.cm, project.root, pkg.pending), files: pkg.pending.files.map((f) => ({ path: f.path, gone: f.gone })), ...(shelve !== undefined ? { shelve } : { read: (rel: string) => Buffer.from(sent.get(rel) ?? '', 'base64') }), ...(pkg.pending.straight ? { straight: true } : {}) }, extra)
          : await m.createWorktreeOn(projectId, pkg.ws.name, branch, extra, pkg.ws.baseCs !== undefined ? { baseCs: await changesetHere(m.cm, project.root, { cs: pkg.ws.baseCs, guid: pkg.ws.baseGuid }) } : {});
      copy?.made?.(ws.id);
      let landed: ReturnType<WorktreeMover['landWhole']>;
      try {
        if (pkg.wip) await applyWip(ws.path, pkg.wip);
        if (pkg.scratch?.length) landScratch(ws.path, pkg.scratch);
        landed = this.landWhole(pkg, ws, threads);
      } catch (err) {
        // A copy to run a command on is deleted by who made it: its work is on the other computer.
        if (!copy) await this.deps.controller.archive(ws.id, true, { quiet: true, moves: true }).catch(() => undefined);
        throw err;
      }
      const carried = [pkg.wip ? 'its changes not committed' : '', pkg.scratch?.length ? 'its scratch folder' : ''].filter(Boolean).join(' and ');
      const stayed = pkg.pending?.left?.length ? ` Stayed on ${from}: ${pkg.pending.left.slice(0, 5).join(', ')}${pkg.pending.left.length > 5 ? ` and ${pkg.pending.left.length - 5} more` : ''} (secrets and Beluga’s own files don’t travel).` : '';
      const channel = `${WS}${ws.id}`;
      const at = (this.deps.now ?? Date.now)();
      m.saveHistory(ws.id, [
        ...landed.history.map((l) => ({ ...l, channel }) as LogItem),
        { id: `continued-${at}`, type: 'system', channel, text: `${cameFrom(from, copy)} ${pkg.pending ? `with its pending changes, on ${pkg.ws.branch}` : `on ${branch}`}${carried ? `, with ${carried}` : ''}. ${GOES_ON[landed.resumes ? 'resumes' : 'replays']}${this.leftWords(pkg, from)}${stayed}${kept.length ? ` Your own ${pkg.ws.branch} had other work here: it is kept as ${kept.join(', ')}.` : ''}`, ts: at, level: 'info' } as LogItem,
      ]);
      this.adoptThreads(pkg, ws, threads);
      await this.deps.controller.refresh();
      return ws.id;
    } catch (err) {
      await dropBranches(project.root, made);
      throw err;
    } finally {
      // Your computers are one Plastic user: the shelve goes once applied, or once it couldn't be (the task stays where it was).
      if (shelve !== undefined) await m.dropShelve(project.root, shelve);
    }
  }

  /** A chat with no worktree, here as a chat of its own (no project): its conversation and scratch folder. → its id. */
  private async landChat(pkg: WorktreePackage, from: string, threads: Readonly<Record<string, string>>, copy?: LandCopy): Promise<string> {
    const m = this.deps.controller.manager;
    const asker = currentMaker();
    const chat = await m.createChat(CHATS_PROJECT, pkg.ws.name, undefined, asker ? { askedBy: asker } : {});
    copy?.made?.(chat.id);
    let landed: ReturnType<WorktreeMover['landWhole']>;
    try {
      m.markContinuedFrom(chat.id, from, agentThere(from, copy));
      if (pkg.ws.agent) m.setAgent(chat.id, pkg.ws.agent as AgentRef);
      if (pkg.ws.model) m.setModel(chat.id, pkg.ws.model);
      if (pkg.ws.effort !== undefined) m.setEffort(chat.id, pkg.ws.effort);
      if (pkg.ws.named) m.rename(chat.id, pkg.ws.name);
      if (pkg.scratch?.length) landScratch(chat.path, pkg.scratch);
      landed = this.landWhole(pkg, chat, threads);
    } catch (err) {
      if (!copy) await this.deps.controller.archive(chat.id, true, { quiet: true, moves: true }).catch(() => undefined);
      throw err;
    }
    const channel = `${WS}${chat.id}`;
    const at = (this.deps.now ?? Date.now)();
    m.saveHistory(chat.id, [
      ...landed.history.map((l) => ({ ...l, channel }) as LogItem),
      { id: `continued-${at}`, type: 'system', channel, text: `${cameFrom(from, copy)}${pkg.scratch?.length ? ', with its scratch folder' : ''}. ${GOES_ON[landed.resumes ? 'resumes' : 'replays']}${this.leftWords(pkg, from)}`, ts: at, level: 'info' } as LogItem,
    ]);
    this.adoptThreads(pkg, chat, threads);
    if (pkg.archived) await this.deps.controller.archive(chat.id, true, { quiet: true, moves: true });
    await this.deps.controller.refresh();
    return chat.id;
  }

  /**
   * The new one is there: this one is archived, saying where it went (its branch stays), with what
   * moved along: a chat's worktrees and the threads under it. One with files that could not go is kept.
   */
  async done(id: string, to: string): Promise<void> {
    const { manager } = this.deps.controller;
    const ws = manager.find(id);
    if (!ws || ws.archived) return;
    const all = this.deps.store.getState().projects.flatMap((p) => p.workspaces);
    const threads = familyIds(all, id).flatMap((x) => manager.find(x) ?? []).filter((w) => w.thread && !w.archived);
    const treesOf = (w: Workspace): Workspace[] => (w.kind === 'chat' && w.worktrees?.length ? manager.liveWorktreesOf(w) : []);
    const trees = [ws, ...threads].flatMap(treesOf);
    for (const w of [ws, ...threads, ...trees]) {
      manager.markContinuedOn(w.id, to);
      const stays = this.stayed.get(w.id);
      this.stayed.delete(w.id);
      if (!stays) continue;
      // Its files are in the conversation's folder and in its first worktree's: both stay.
      for (const x of [w, ...treesOf(w).slice(0, 1)]) manager.markKept(x.id, leftWhy(stays));
    }
    await this.deps.controller.archive(id, false, { quiet: true, moves: true });
    for (const w of [...threads, ...trees]) if (!manager.find(w.id)?.archived) await this.deps.controller.archive(w.id, false, { quiet: true, moves: true });
  }

  /** A worktree landed here whose move didn't finish: archived again (its branch stays). */
  async undo(id: string): Promise<void> {
    const ws = this.deps.controller.manager.find(id);
    if (!ws?.continuedFrom) throw new Error('That worktree didn’t come from another computer');
    // A pending changes task's work is still on the computer it came from: archived here without it.
    if (!ws.archived && shelved(ws)) this.deps.controller.manager.markContinuedOn(id, ws.continuedFrom);
    if (!ws.archived) await this.deps.controller.archive(id, true, { quiet: true, moves: true });
  }

  private busy(id: string): boolean {
    const live = liveFrom(this.deps.store.getState());
    // Its threads are archived with it here, so one at work holds it too.
    return live.busy(`${WS}${id}`) || live.asking(`${WS}${id}`) || familyHolds(this.deps.store.getState(), id);
  }

  private history(id: string): LogItem[] {
    const channel = `${WS}${id}`;
    const saved = this.deps.controller.manager.loadHistory<LogItem>(id);
    const known = new Set(saved.map((l) => l.id));
    const live = this.deps.store.getState().log.filter((l) => l.channel === channel);
    // The newest of each: a file saved a moment ago can still say an answer is being written.
    const now = new Map(live.map((l) => [l.id, l]));
    // It goes to another computer, whose Beluga may be older: image links as that one reads them.
    return mapStrings([...saved.map((l) => now.get(l.id) ?? l), ...live.filter((l) => !known.has(l.id))], withLegacyLinks);
  }

  private async project(ws: Workspace): Promise<WorktreeCheck['project']> {
    const p = this.deps.store.getState().projects.find((x) => x.workspaces.some((w) => w.id === ws.id));
    const root = p?.root ?? ws.projectRoot;
    // A Plastic project's identity stands where the origin does.
    const origin = ws.plasticTask ? await this.deps.controller.manager.remoteOf(ws.projectId) : (await tryGit(root, ['remote', 'get-url', 'origin']))?.trim();
    const came = ws.plasticTask ? undefined : receivedAt(root);
    // No address, or one the other computer can't clone: it knows it by the id it goes by, or gets it sent (machines/send-project.ts).
    const first = came || ws.plasticTask ? undefined : await rootCommit(root).catch(() => undefined);
    const own = first && /^[0-9a-f]{40}$/.test(first) ? sentIdOf(root, first) : undefined;
    // The address is what its sender said and nobody checked: only they get it back, so it never steers another member's work.
    const by = currentAsker();
    const address = origin || (by?.kind === 'member' && by.id === came?.by ? came.origin : undefined);
    return { name: p?.name ?? 'project', ...(address ? { origin: address } : {}), ...(came || own ? { sent: came?.project ?? own! } : {}) };
  }
}

const movers = new WeakMap<WorkspaceController, WorktreeMover>();
/** The daemon's worktree mover (one per controller: it keeps packages between pieces). */
export function worktreeMover(store: Store, controller: WorkspaceController, places?: MoverPlaces): WorktreeMover {
  let m = movers.get(controller);
  if (!m) movers.set(controller, (m = new WorktreeMover({ store, controller })));
  if (places) m.places = places;
  return m;
}
