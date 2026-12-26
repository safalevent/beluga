import { z } from 'zod';
import type { WorktreeCheck } from '../core/worktree-move.js';
import type { Store } from '../core/store.js';
import { type ScratchFile, packScratch } from '../core/worktree-carry.js';
import { isSecretPath } from '../core/shares.js';
import { bringLater } from '../factory/artifact-pieces.js';
import { bundleSnapshot, commitsToAsk, takeSnapshot } from '../factory/copy-git.js';
import { MEMBER_REFUSED } from '../factory/member-coverage.js';
import type { RunThereResult } from '../factory/run-there.js';
import { COPY_AGAIN, COPY_STOPPED, type CopyPackage, type CopyReady, type CopyRunAsk, scratchNotes } from '../factory/warm-copies.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { PlaceRun } from '../shared/place-runs.js';
import { type MoveCaller, sendOver } from './move-plan.js';

/**
 * This computer's side of run_on_place (factory/warm-copies.ts is the other): the worktree as it is
 * now goes to its copy on the place, only what the copy lacks, straight over the link. Nothing is
 * committed, moved or pushed here. What ran where is kept for the chat's Info panel, and the copies
 * go when the worktree does; one that is kept is asked about first.
 */

/** Getting the project ready there (a first clone, its setup) can take this long. */
const READY_MS = 30 * 60_000;
const DEFAULT_RUN_SEC = 120;
/** The run before it in the same copy: up to a command's longest time. */
const TURN_MS = 60 * 60_000;
const CALL_MS = 10 * 60_000;
export const copyCallMs = (method: string, timeoutSec = DEFAULT_RUN_SEC): number => (method === 'machines.copies.ready' ? READY_MS : method === 'machines.copies.run' ? timeoutSec * 1000 + READY_MS + TURN_MS : CALL_MS);

export interface RunOpts {
  readonly keep?: boolean;
  readonly timeoutSec?: number;
  readonly artifacts?: readonly string[];
}

/** The worktree that goes: a chat's own, or the worktree itself. */
export interface SourceTree {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export interface SendCopyDeps {
  /** This daemon. */
  readonly local: MoveCaller;
  readonly remote: MoveCaller;
  readonly placeName: string;
  /** This computer, as the place names it. */
  readonly from: string;
  /** False once its chat was put away here: then nothing starts there. */
  readonly wanted?: () => boolean;
  readonly sendPackage: (pkg: CopyPackage) => { readonly token: string; readonly chunks: number };
  /** Whether the owner allowed this setup command here: their yes goes along for this run (the daemon says it, never an agent). */
  readonly allowsSetup?: (command: string) => boolean;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** A Beluga there from before copies stayed: it doesn't know the call, or (a factory) refuses it. */
const olderWithoutCopies = (err: unknown): boolean => /^Unknown method/.test(errorText(err)) || errorText(err) === MEMBER_REFUSED;

/** Run it in this worktree's copy there. Undefined: that Beluga keeps no copies, so nothing ran and nothing was sent. */
export async function runInCopy(d: SendCopyDeps, tree: SourceTree, project: { readonly name: string; readonly origin: string }, command: string, o: RunOpts): Promise<RunThereResult | undefined> {
  for (let again = false; ; again = true) {
    const { snap, secretsLeft } = await takeSnapshot(tree.path);
    const files = packScratch(tree.path).files.filter((f) => !isSecretPath(f.path));
    const scratch = scratchNotes(files);
    let there: CopyReady;
    try {
      there = (await d.remote.call('machines.copies.ready', { source: tree.id, project, commits: (await commitsToAsk(tree.path)).slice(0, 200), scratch })) as CopyReady;
    } catch (err) {
      if (olderWithoutCopies(err)) return undefined;
      throw err;
    }
    // Only a Beluga that knows machines.ready.say names a waiting setup.
    if (there.setup && !there.setup.why) await d.remote.call('machines.ready.say', there.setup.run, there.setup.command, d.allowsSetup?.(there.setup.command) ?? false).catch(() => undefined);
    const wanted = new Set(there.scratch);
    const pkg: CopyPackage = {
      copy: 1,
      ...(there.snap === snap ? {} : { git: await bundleSnapshot(tree.path, snap, there.have, there.snap) }),
      scratch: files.filter((f: ScratchFile) => wanted.has(f.path)),
    };
    const packed = d.sendPackage(pkg);
    await sendOver(d.local, d.remote, 'workspaces', packed, () => undefined, d.placeName);
    const ask: CopyRunAsk = { source: tree.id, project, name: tree.name, from: d.from, snap, token: packed.token, scratch, command, ...(o.keep ? { keep: true } : {}), ...(o.timeoutSec ? { timeoutSec: o.timeoutSec } : {}), ...(o.artifacts?.length ? { artifacts: [...o.artifacts] } : {}) };
    if (d.wanted?.() === false) throw new Error(COPY_STOPPED);
    try {
      const r = await bringLater(d.remote, (await d.remote.call('machines.copies.run', ask)) as RunThereResult);
      return secretsLeft ? { ...r, secretsLeft } : r;
    } catch (err) {
      // Another run changed the copy between the two calls: once more, from how it is now.
      if (again || errorText(err) !== COPY_AGAIN) throw err;
    }
  }
}

const Row = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  source: z.string(),
  placeId: z.string(),
  place: z.string(),
  command: z.string(),
  state: z.enum(['running', 'passed', 'failed', 'timed-out', 'no-answer']),
  at: z.number(),
  copy: z.object({ id: z.string(), state: z.enum(['warm', 'kept']), until: z.number().optional() }).optional(),
  leftAt: z.number().optional(),
});

export interface PlaceRunsDeps {
  /** ~/.beluga/place-runs.json */
  readonly file: string;
  readonly store: Pick<Store, 'dispatch'>;
  /** One call on a place, as you. Rejects in plain words when it is offline. */
  readonly callPlace: (placeId: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

const stateOf = (r: RunThereResult): PlaceRun['state'] => (r.timedOut ? 'timed-out' : r.ok && !r.exitCode ? 'passed' : 'failed');

/** What ran where, and the copies left there. */
export class PlaceRuns {
  private rows: readonly PlaceRun[];

  constructor(private readonly deps: PlaceRunsDeps) {
    const parsed = z.object({ runs: z.array(Row).max(5_000) }).safeParse(readJson(deps.file));
    // One that ran as Beluga quit: its answer went nowhere.
    this.rows = parsed.success ? parsed.data.runs.map((r) => (r.state === 'running' ? { ...r, state: 'no-answer' as const } : r)) : [];
    this.show();
  }

  /** Run it, with its row in the chat's Info panel. */
  async track(place: { readonly id: string; readonly name: string }, chat: { readonly id: string; readonly name: string }, source: string, command: string, work: () => Promise<RunThereResult>): Promise<RunThereResult> {
    const id = `${place.id}:${source}`;
    const at = this.now();
    const before = this.rows.find((r) => r.id === id);
    this.put({ id, workspaceId: chat.id, name: chat.name, source, placeId: place.id, place: place.name, command, state: 'running', at, ...(before?.copy ? { copy: before.copy } : {}) });
    // A newer run has the row by then: only the copy is this one's to say.
    const done = (state: PlaceRun['state'], copy: PlaceRun['copy']): void => {
      const now = this.rows.find((r) => r.id === id);
      if (!now) return;
      const { copy: _was, ...rest } = now;
      const row: PlaceRun = { ...rest, ...(now.at === at ? { state } : {}), ...(copy ? { copy } : {}) };
      // A kept copy stays as that run left it, so it keeps its own row; the next run gets another copy and row.
      if (copy?.state === 'kept' && now.at === at) this.save([...this.rows.filter((r) => r.id !== id), { ...row, id: `${id}:${copy.id}` }]);
      else this.put(row);
    };
    try {
      const r = await work();
      done(stateOf(r), r.copy ?? (r.kept ? { id: r.kept, state: 'kept' } : undefined));
      return r;
    } catch (err) {
      done('no-answer', this.rows.find((r) => r.id === id)?.copy);
      throw err;
    }
  }

  /** Whether this worktree's run there is still one of a chat here. */
  has(placeId: string, source: string): boolean {
    return this.rows.some((r) => r.id === `${placeId}:${source}`);
  }

  /** Delete the copy there, a kept one too: the owner asked. */
  async remove(id: string): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (!row) return;
    await this.deps.callPlace(row.placeId, 'machines.copies.remove', [{ source: row.source, ...(row.copy ? { id: row.copy.id } : {}), kept: true }]);
    this.drop(id);
  }

  /** The kept copy stays there, and is asked about no more. */
  leave(id: string): void {
    this.drop(id);
  }

  /** Its chat or worktree was archived or deleted here: its warm copies go, a kept one is asked about. */
  async gone(workspaceId: string): Promise<void> {
    for (const r of this.rows.filter((x) => (x.workspaceId === workspaceId || x.source === workspaceId) && x.leftAt === undefined)) {
      if (r.copy?.state === 'kept') {
        this.put({ ...r, leftAt: this.now() });
        continue;
      }
      this.drop(r.id);
      // Offline: its own time limit there takes it.
      await this.deps.callPlace(r.placeId, 'machines.copies.remove', [{ source: r.source }]).catch((err: unknown) => this.deps.log?.(`run copies: ${r.place} deletes its copy later: ${errorText(err)}`));
    }
  }

  /** Restored: its kept copies are its own again. */
  back(workspaceId: string): void {
    for (const r of this.rows.filter((x) => x.leftAt !== undefined && (x.workspaceId === workspaceId || x.source === workspaceId))) {
      const { leftAt: _left, ...rest } = r;
      this.put(rest);
    }
  }

  private put(row: PlaceRun): void {
    this.save([...this.rows.filter((r) => r.id !== row.id), row]);
  }

  private drop(id: string): void {
    this.save(this.rows.filter((r) => r.id !== id));
  }

  private save(rows: readonly PlaceRun[]): void {
    this.rows = rows;
    writeJson(this.deps.file, { runs: rows });
    this.show();
  }

  private show(): void {
    this.deps.store.dispatch({ type: 'place_runs', runs: this.rows });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/** Whether this worktree gets a copy that stays: a git one, of a project the place can find by its address. */
export const copyable = (check: Pick<WorktreeCheck, 'chat' | 'project'>): check is { readonly project: { readonly name: string; readonly origin: string } } => !check.chat && Boolean(check.project.origin);
