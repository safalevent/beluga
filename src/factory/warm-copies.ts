import { createHash, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ShellReply } from '../core/gateway/serve.js';
import { type CopyReady, type CopyReadyAsk, type CopyRunAsk, type ScratchNote, Sha } from '../shared/copy-ask.js';
import { SCRATCH_DIR } from '../shared/scratch-dir.js';
import { type ScratchFile, ScratchFiles, landScratch, packScratch } from '../core/worktree-carry.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { tryGit } from '../workspaces/git.js';
import { type ArtifactsAnswer, type HoldPackage, answerArtifacts } from './artifact-pieces.js';
import { collectArtifacts } from './artifacts.js';
import { type SentSnapshot, bringTo, commitsHere, dropHeld, holdSnapshot, holds } from './copy-git.js';
import { KEPT_ASKED } from './residue.js';

/**
 * The place's side of run_on_place: one warm copy for each worktree that runs commands here. The
 * copy stays after a run, so the next one sends and rebuilds only what changed. It goes when nobody
 * used it for WARM_MS, when its worktree goes on the computer it came from, or when its owner says
 * so. One that `keep` was asked for stays as that run left it until its owner deletes it: a rerun gets
 * another copy. One that somebody took over here (Keep, Archive, an agent in it) is theirs from then on.
 *
 * A copy belongs to who asked for it (`owner`): nobody else's ask ever finds it.
 */

/** A copy nobody runs anything in for this long is deleted. */
export const WARM_MS = 60 * 60_000;
/** How often what is due, or could not be deleted before, is looked at. */
export const SWEEP_MS = 5 * 60_000;
/** What the copy was made from is not here any more: ask again from the start. */
export const COPY_STOPPED = 'Stopped: its chat was archived or deleted';
export const COPY_AGAIN = 'That copy changed meanwhile: send it again';

/** What travels: only what was missing. */
export const CopyPackage = z.object({ copy: z.literal(1), git: z.object({ ref: z.string().max(100), bundle: z.string() }).strict().optional(), scratch: ScratchFiles }).strict();
export interface CopyPackage {
  readonly copy: 1;
  readonly git?: SentSnapshot;
  readonly scratch: readonly ScratchFile[];
}

/** The copy after a run: `until` when it goes by itself; kept: only when its owner deletes it. */
export interface CopyLeft {
  readonly id: string;
  readonly state: 'warm' | 'kept';
  readonly until?: number;
}

export interface CopyRunResult extends ShellReply, ArtifactsAnswer {
  readonly copy?: CopyLeft;
}

const CopyRecord = z.object({
  id: z.string().max(200),
  key: z.string().max(60),
  root: z.string().max(4096),
  branch: z.string().max(250),
  snap: Sha.optional(),
  state: z.enum(['making', 'running', 'warm', 'kept', 'going']),
  usedAt: z.number(),
});
type CopyRecord = z.infer<typeof CopyRecord>;

export interface WarmCopiesDeps {
  /** ~/.beluga/run-copies.json */
  readonly file: string;
  /** The project's id here: there already (by its origin), or got ready now. */
  readonly ready: (project: { readonly name: string; readonly origin: string }) => Promise<string>;
  /** The project's id, when it is here: `ready` was asked just before each run, so its setup isn't started twice. */
  readonly here?: (origin: string) => Promise<string | undefined>;
  readonly rootOf: (projectId: string) => string | undefined;
  /** A worktree on `branch`, owned by who asks → its id. */
  readonly create: (projectId: string, name: string, branch: string, from: string) => Promise<string>;
  /** Its folder, while it is a live worktree here. */
  readonly pathOf: (id: string) => string | undefined;
  readonly take: (token: string) => unknown;
  /** Artifacts too big for the answer wait here to be fetched. */
  readonly hold: HoldPackage;
  readonly exec: (cwd: string, command: string, timeoutSec: number | undefined, signal: AbortSignal) => Promise<ShellReply>;
  /** What a command left running in the folder is stopped. */
  readonly stopLeft: (dir: string) => Promise<unknown>;
  /** Deleted for good: its folder and `branch`, whatever a command there checked out. Throws when it could not. */
  readonly remove: (id: string, branch: string) => Promise<void>;
  /** Somebody here took it over (Keep, Archive, an agent works in it): no copy any more. */
  readonly taken: (id: string) => boolean;
  /** It is a worktree like any other from now on. */
  readonly letGo: (id: string) => void;
  readonly markKept: (id: string, why: string) => void;
  /** Worktrees here that were made as copies: one the book does not know was cut off as it was made. */
  readonly marked: () => ReadonlyArray<{ readonly id: string; readonly branch: string }>;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

const hashOf = (f: ScratchFile): string => createHash('sha1').update(Buffer.from(f.data, 'base64')).digest('hex');
export const scratchNotes = (files: readonly ScratchFile[]): ScratchNote[] => files.map((f) => ({ path: f.path, hash: hashOf(f) }));
const keyOf = (owner: string, source: string): string => createHash('sha256').update(JSON.stringify([owner, source])).digest('hex').slice(0, 24);
/** A kept copy's key: its owner finds it, and no run does. */
const oldKey = (key: string): string => `${key}:old`;
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'work';

export type { CopyReady, CopyReadyAsk, CopyRunAsk } from '../shared/copy-ask.js';

export class WarmCopies {
  private records: readonly CopyRecord[];
  /** The last run waiting or going for each key: runs in one copy go one after the other. */
  private readonly lines = new Map<string, Promise<unknown>>();
  private readonly running = new Map<string, AbortController>();
  /** Being made or run in this process: a sweep leaves them. */
  private readonly active = new Set<string>();
  private readonly making = new Set<string>();
  /** Counts up when a worktree's chat goes there: runs that came before it never start. */
  private readonly ended = new Map<string, number>();
  /** Asked to go while it ran. */
  private readonly leaving = new Set<string>();

  constructor(private readonly deps: WarmCopiesDeps) {
    const parsed = z.object({ copies: z.array(CopyRecord).max(1_000) }).safeParse(readJson(deps.file));
    this.records = parsed.success ? parsed.data.copies : [];
  }

  /** How many commands run in copies now. */
  get busy(): number {
    return this.running.size;
  }

  async ready(owner: string, ask: CopyReadyAsk): Promise<CopyReady> {
    const root = this.rootOf(await this.deps.ready(ask.project));
    const at = this.live(keyOf(owner, ask.source));
    const here = new Map(at ? scratchNotes(packScratch(at.dir).files).map((n) => [n.path, n.hash]) : []);
    return {
      have: await commitsHere(root, ask.commits),
      ...(at?.rec.snap ? { snap: at.rec.snap } : {}),
      scratch: ask.scratch.filter((n) => here.get(n.path) !== n.hash).map((n) => n.path),
    };
  }

  async run(owner: string, ask: CopyRunAsk): Promise<CopyRunResult> {
    const parsed = CopyPackage.safeParse(this.deps.take(ask.token));
    if (!parsed.success) throw new Error('What came over isn’t a copy this Beluga can read (update Beluga on both computers)');
    const pkg = parsed.data;
    const key = keyOf(owner, ask.source);
    const era = this.ended.get(key) ?? 0;
    const projectId = (await this.deps.here?.(ask.project.origin)) ?? (await this.deps.ready(ask.project));
    const root = this.rootOf(projectId);
    // Held before it waits its turn: a run before it may let go of the snapshot this one builds on.
    if (pkg.git) await holdSnapshot(root, key, ask.snap, pkg.git).catch((err: unknown) => Promise.reject(/prerequisite|bad object|unresolved|missing/i.test(errorText(err)) ? new Error(COPY_AGAIN) : err));
    else if (!(await holds(root, key, ask.snap))) throw new Error(COPY_AGAIN);
    return this.inLine(key, async () => {
      try {
        if ((this.ended.get(key) ?? 0) !== era) throw new Error(COPY_STOPPED);
        return await this.runNow(key, projectId, root, ask, pkg);
      } finally {
        // No copy builds on what it held (it failed, or its copy is kept).
        if (!this.waiting(key) && !this.records.some((r) => r.key === key)) await dropHeld(root, key).catch(() => undefined);
      }
    });
  }

  /**
   * Delete this worktree's copies here, one that runs now too (its command stops, and those that wait
   * never start). `id`: only that one. → how many went.
   */
  async remove(owner: string, source: string, opts: { readonly id?: string; readonly kept?: boolean } = {}): Promise<number> {
    const key = keyOf(owner, source);
    if (opts.id === undefined) this.ended.set(key, (this.ended.get(key) ?? 0) + 1);
    const mine = this.records.filter((r) => (r.key === key || r.key === oldKey(key)) && (opts.id === undefined || r.id === opts.id) && (opts.kept === true || r.state !== 'kept'));
    let went = 0;
    for (const r of mine) {
      if (this.active.has(r.id)) {
        this.leaving.add(r.id);
        this.running.get(r.id)?.abort();
        await this.lines.get(key)?.catch(() => undefined);
      } else await this.drop(r);
      if (this.records.some((x) => x.id === r.id)) throw new Error('It couldn’t be deleted now: Beluga there tries again by itself');
      went++;
    }
    return went;
  }

  /** What is due goes; what could not go before is tried again; what a crash left goes too. */
  async sweep(): Promise<number> {
    const now = this.now();
    const due = this.records.filter((r) => !this.active.has(r.id) && r.state !== 'kept' && (r.state !== 'warm' || now - r.usedAt >= WARM_MS));
    let went = 0;
    for (const { id } of due) {
      // As it is now: a run may have taken it while the one before it was deleted.
      const r = this.records.find((x) => x.id === id);
      if (!r || this.active.has(id) || (r.state === 'warm' && now - r.usedAt < WARM_MS)) continue;
      if (this.deps.taken(id)) await this.release(r);
      else await this.drop(r);
      went++;
    }
    // A kept one its owner put away here by hand is theirs: only forgotten, never deleted.
    const gone = this.records.filter((r) => r.state === 'kept' && !this.active.has(r.id) && !this.deps.pathOf(r.id));
    if (gone.length) this.save(this.records.filter((r) => !gone.includes(r)));
    // While one is made here it has its mark and is not in the book yet.
    if (!this.making.size) for (const { id, branch } of this.deps.marked()) if (!this.records.some((r) => r.id === id) && !this.deps.taken(id)) await this.deps.remove(id, branch).catch((err: unknown) => this.deps.log?.(`run copies: couldn't delete ${id}: ${errorText(err)}`));
    return went;
  }

  /** Sweep now and then on. → stop. */
  start(): () => void {
    const once = (): void => void this.sweep().catch((err: unknown) => this.deps.log?.(`run copies: couldn't sweep: ${errorText(err)}`));
    once();
    const timer = setInterval(once, SWEEP_MS);
    timer.unref();
    return () => clearInterval(timer);
  }

  private async runNow(key: string, projectId: string, root: string, ask: CopyRunAsk, pkg: CopyPackage): Promise<CopyRunResult> {
    const rec = await this.copyAt(key, projectId, root, ask);
    const dir = this.deps.pathOf(rec.id);
    const stop = new AbortController();
    this.active.add(rec.id);
    this.running.set(rec.id, stop);
    if (this.leaving.has(rec.id)) stop.abort();
    try {
      if (!dir) throw new Error('Its copy went away before the command ran');
      this.put({ ...rec, snap: ask.snap, state: 'running', usedAt: this.now() });
      this.scratchAs(dir, ask.scratch, pkg.scratch);
      const reply = await this.deps.exec(dir, ask.command, ask.timeoutSec, stop.signal);
      const got = ask.artifacts?.length ? await collectArtifacts(dir, ask.artifacts) : undefined;
      return { ...reply, ...(got ? answerArtifacts(got, this.deps.hold) : {}), ...(this.leaving.has(rec.id) ? {} : { copy: this.leftAs(rec.id, ask.keep === true) }) };
    } finally {
      if (dir) await this.deps.stopLeft(dir).catch(() => undefined);
      await this.settle(rec, ask);
    }
  }

  /** After a run, however it ended: warm or kept, or gone when that was asked meanwhile. */
  private async settle(rec: CopyRecord, ask: CopyRunAsk): Promise<void> {
    this.running.delete(rec.id);
    this.active.delete(rec.id);
    const now = this.records.find((r) => r.id === rec.id);
    if (!now) return;
    if (this.leaving.delete(rec.id)) return this.drop(now);
    const kept = ask.keep === true;
    this.put({ ...now, ...(kept ? { key: oldKey(now.key) } : {}), state: kept ? 'kept' : 'warm', usedAt: this.now() });
    if (kept) this.deps.markKept(rec.id, KEPT_ASKED);
  }

  private leftAs(id: string, keep: boolean): CopyLeft {
    return keep ? { id, state: 'kept' } : { id, state: 'warm', until: this.now() + WARM_MS };
  }

  /** This key's copy brought to the snapshot; a new one when there is none, or it can't be. */
  private async copyAt(key: string, projectId: string, root: string, ask: CopyRunAsk): Promise<CopyRecord> {
    const at = this.live(key);
    if (at && this.deps.taken(at.rec.id)) await this.release(at.rec);
    else if (at) {
      this.active.add(at.rec.id);
      try {
        await bringTo(at.dir, at.rec.branch, ask.snap);
        await dropHeldUnlessWaited(root, key, ask.snap, this.waiting(key));
        return at.rec;
      } catch (err) {
        this.deps.log?.(`run copies: ${at.rec.id} couldn't be brought up to date, making a new one: ${errorText(err)}`);
        this.active.delete(at.rec.id);
        await this.drop(at.rec, { held: false });
      }
    }
    return this.makeCopy(key, projectId, root, ask);
  }

  private async makeCopy(key: string, projectId: string, root: string, ask: CopyRunAsk): Promise<CopyRecord> {
    const branch = `beluga-run/${slug(ask.name)}-${randomUUID().slice(0, 8)}`;
    if ((await tryGit(root, ['branch', '--no-track', branch, `${ask.snap}^`])) === undefined) throw new Error(COPY_AGAIN);
    this.making.add(branch);
    let rec: CopyRecord | undefined;
    try {
      const id = await this.deps.create(projectId, ask.name, branch, ask.from);
      rec = { id, key, root, branch, state: 'making', usedAt: this.now() };
      this.active.add(id);
      this.put(rec);
      const dir = this.deps.pathOf(id);
      if (!dir) throw new Error('Its copy went away before the command ran');
      await bringTo(dir, branch, ask.snap);
      return rec;
    } catch (err) {
      if (rec) {
        this.active.delete(rec.id);
        await this.drop(rec);
      } else await tryGit(root, ['branch', '-D', branch]);
      if (/git-lfs|smudge filter lfs/i.test(errorText(err))) throw new Error('This work has Git LFS files that only the computer it comes from has, and Beluga can’t send those. Push them to origin, then run it again');
      throw err;
    } finally {
      this.making.delete(branch);
    }
  }

  /** The scratch folder as it is there: what came is written, and what is not there any more goes. */
  private scratchAs(dir: string, notes: readonly ScratchNote[], came: readonly ScratchFile[]): void {
    const wanted = new Set(notes.map((n) => n.path));
    const root = path.join(dir, SCRATCH_DIR);
    for (const f of packScratch(dir, { bytes: Infinity, files: Infinity }).files) if (!wanted.has(f.path)) rmSync(path.join(root, f.path), { force: true });
    landScratch(dir, came);
    // A new copy, or one a run before this changed, lacks what was here when this one asked.
    const here = new Map(scratchNotes(packScratch(dir, { bytes: Infinity, files: Infinity }).files).map((n) => [n.path, n.hash]));
    if (notes.some((n) => here.get(n.path) !== n.hash)) throw new Error(COPY_AGAIN);
  }

  /** Delete it. What can't go now is marked, and each sweep tries it again. */
  private async drop(rec: CopyRecord, opts: { readonly held?: boolean } = {}): Promise<void> {
    this.put({ ...rec, state: 'going' });
    try {
      await this.deps.remove(rec.id, rec.branch);
    } catch (err) {
      this.deps.log?.(`run copies: couldn't delete ${rec.id}, trying again later: ${errorText(err)}`);
      return;
    }
    if (opts.held !== false && !rec.key.endsWith(':old')) await dropHeld(rec.root, rec.key).catch(() => undefined);
    this.save(this.records.filter((r) => r.id !== rec.id));
  }

  /** Somebody here took it over: Beluga forgets it was a copy, and deletes nothing. */
  private async release(rec: CopyRecord): Promise<void> {
    this.save(this.records.filter((r) => r.id !== rec.id));
    this.deps.letGo(rec.id);
  }

  private live(key: string): { readonly rec: CopyRecord; readonly dir: string } | undefined {
    const rec = this.records.find((r) => r.key === key && r.state !== 'going' && r.state !== 'making');
    const dir = rec && this.deps.pathOf(rec.id);
    return rec && dir ? { rec, dir } : undefined;
  }

  private rootOf(projectId: string): string {
    const root = this.deps.rootOf(projectId);
    if (!root) throw new Error('That project isn’t here');
    return root;
  }

  private readonly waits = new Map<string, number>();
  private waiting(key: string): boolean {
    return (this.waits.get(key) ?? 0) > 1;
  }

  private async inLine<T>(key: string, work: () => Promise<T>): Promise<T> {
    this.waits.set(key, (this.waits.get(key) ?? 0) + 1);
    const before = this.lines.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    this.lines.set(key, mine);
    try {
      return await mine;
    } finally {
      const left = (this.waits.get(key) ?? 1) - 1;
      if (left) this.waits.set(key, left);
      else {
        this.waits.delete(key);
        this.lines.delete(key);
      }
    }
  }

  private put(rec: CopyRecord): void {
    this.save([...this.records.filter((r) => r.id !== rec.id), rec]);
  }

  private save(records: readonly CopyRecord[]): void {
    this.records = records;
    writeJson(this.deps.file, { copies: records });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/** Older snapshots go once no other run waits: one that does may build on them. */
const dropHeldUnlessWaited = (root: string, key: string, snap: string, waited: boolean): Promise<void> => (waited ? Promise.resolve() : dropHeld(root, key, snap));
