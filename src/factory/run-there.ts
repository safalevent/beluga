import { z } from 'zod';
import type { ShellReply } from '../core/gateway/serve.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { type ArtifactsAnswer, type HoldPackage, answerArtifacts } from './artifact-pieces.js';
import { collectArtifacts } from './artifacts.js';
import { KEPT_ASKED } from './residue.js';
import type { CopyLeft } from './warm-copies.js';

/**
 * Run my worktree's command on the factory (BLG-1538): `run_there` in a member's chat. Their Mac
 * sends the worktree as a move does (its branch, changes not committed, scratch folder) without
 * archiving anything there; the factory gets the project ready, lands it as a short-lived worktree
 * of that member's, runs the command there (the tests, a build), sends the output back, and deletes
 * the worktree unless `keep` was asked. The worktree goes after a failed command, a timeout and a
 * dropped link too; one a crash left behind is swept.
 *
 * This is the one-shot way: a chat with no worktree, a Plastic task, and a member's older Beluga. A git
 * worktree gets a copy that stays warm between runs (warm-copies.ts).
 */

export interface RunThereAsk {
  /** The package the member's Mac sent (workspaces.moveReceive), by its token. */
  readonly token: string;
  /** `chat`: a chat with no worktree, so there is no project to get ready. */
  readonly project: { readonly name: string; readonly origin?: string; readonly chat?: true };
  /** Where it came from ("Kayra’s MacBook"). */
  readonly from: string;
  readonly command: string;
  readonly keep?: boolean;
  readonly timeoutSec?: number;
  /** Paths or globs in the worktree to bring back (BLG-1668: test reports, a build), within ARTIFACT_CAP. */
  readonly artifacts?: readonly string[];
}

/** With the files `artifacts` named, and what matched but didn't come (BLG-1668). */
export interface RunThereResult extends ShellReply, ArtifactsAnswer {
  /** Kept (keep: true): its worktree's id on the factory. */
  readonly kept?: string;
  /** The copy it ran in, still there for the next run (warm-copies.ts). */
  readonly copy?: CopyLeft;
  /** Changed files that stayed here: secrets never travel. */
  readonly secretsLeft?: number;
  /** The project's setup there waits for a yes, or didn't run (`why`). */
  readonly setup?: { readonly command: string; readonly why?: string };
}

/** Short-lived worktrees made for run_there and run_on_place, until they're removed (~/.beluga/factory/run-there.json on a factory, ~/.beluga/run-on-place.json on your computers). */
export class ShortLived {
  private ids: string[];
  /** Made by this process and not done yet: a sweep leaves them. */
  private readonly active = new Set<string>();
  constructor(private readonly file: string) {
    const parsed = z.object({ ids: z.array(z.string().max(200)).max(1000) }).safeParse(readJson(file));
    this.ids = parsed.success ? parsed.data.ids : [];
  }
  add(id: string): void {
    this.active.add(id);
    this.ids = [...this.ids.filter((x) => x !== id), id];
    writeJson(this.file, { ids: this.ids });
  }
  drop(id: string): void {
    this.active.delete(id);
    this.ids = this.ids.filter((x) => x !== id);
    writeJson(this.file, { ids: this.ids });
  }
  /** Its run is over: a sweep may take it. */
  over(id: string): void {
    this.active.delete(id);
  }
  /** The ones a crash, or a delete that failed, left behind. */
  left(): readonly string[] {
    return this.ids.filter((id) => !this.active.has(id));
  }
  list(): readonly string[] {
    return this.ids;
  }
}

export interface RunThereDeps {
  /** The project's id on the factory: there already (by its origin), or got ready now. */
  readonly ready: (project: RunThereAsk['project']) => Promise<string>;
  /** The package landed as a worktree of the asking member's → its id. `made` hears it as soon as its folder is there. */
  readonly land: (token: string, projectId: string, from: string, made: (wsId: string) => void) => Promise<string>;
  readonly pathOf: (wsId: string) => string | undefined;
  /** The project's setup in it (dependencies), before the command. */
  readonly setup?: (wsId: string) => Promise<void>;
  readonly exec: (cwd: string, command: string, timeoutSec?: number) => Promise<ShellReply>;
  /** Deleted for good (its branch and folder). */
  readonly remove: (wsId: string) => Promise<void>;
  readonly shortLived: ShortLived;
  /** Artifacts too big for the answer wait here to be fetched. */
  readonly hold: HoldPackage;
  /** A worktree kept (keep: true) is marked Kept, so nothing is left there unseen (BLG-1669). */
  readonly markKept?: (wsId: string, why: string) => void;
}

export async function runThere(deps: RunThereDeps, ask: RunThereAsk): Promise<RunThereResult> {
  const projectId = ask.project.chat ? '' : await deps.ready(ask.project);
  let made: string | undefined;
  const note = (id: string): void => {
    made = id;
    deps.shortLived.add(id);
  };
  const wsId = await deps.land(ask.token, projectId, ask.from, note).catch(async (err: unknown) => {
    // It came halfway (its changes didn't apply): nothing of it stays.
    if (made) await removeShortLived(deps, made);
    throw err;
  });
  if (made !== wsId) note(wsId);
  try {
    const cwd = deps.pathOf(wsId);
    if (!cwd) throw new Error('Its worktree on the factory went away before the command ran');
    await deps.setup?.(wsId);
    const reply = await deps.exec(cwd, ask.command, ask.timeoutSec);
    // A failed run's reports come back too: they say why.
    const got = ask.artifacts?.length ? await collectArtifacts(cwd, ask.artifacts) : undefined;
    const withFiles = got ? { ...reply, ...answerArtifacts(got, deps.hold) } : reply;
    return ask.keep ? { ...withFiles, kept: wsId } : withFiles;
  } finally {
    if (!ask.keep) await removeShortLived(deps, wsId);
    else {
      deps.shortLived.drop(wsId);
      deps.markKept?.(wsId, KEPT_ASKED);
    }
  }
}

async function removeShortLived(deps: Pick<RunThereDeps, 'remove' | 'shortLived'>, wsId: string): Promise<void> {
  try {
    await deps.remove(wsId);
    deps.shortLived.drop(wsId);
  } catch {
    // Kept on the list: the next sweep tries it again.
    deps.shortLived.over(wsId);
  }
}

/** At start and now and then: the short-lived worktrees a crash, or a delete that failed, left behind are removed. */
export async function sweepShortLived(deps: Pick<RunThereDeps, 'remove' | 'shortLived'>): Promise<number> {
  const left = [...deps.shortLived.left()];
  for (const id of left) await removeShortLived(deps, id);
  return left.length;
}
