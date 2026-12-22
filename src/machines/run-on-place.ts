import path from 'node:path';
import { slugify } from '../agent/namer.js';
import type { TaskPlace, TaskPlaces } from '../core/board/task-places.js';
import { needPlace } from '../core/board/task-places.js';
import type { WorktreeCheck } from '../core/worktree-move.js';
import { saveArtifacts } from '../factory/artifacts.js';
import type { RunThereResult } from '../factory/run-there.js';
import { olderThere, projectSent, runThereWords } from '../factory/run-there-here.js';
import { type MoveCaller, sendOver } from './move-plan.js';

/**
 * run_on_place (BLG-1668): "run the tests on lucebox and bring the result back here", on any place.
 * A copy of this worktree as it is now goes there (its branch, changes not committed, scratch folder;
 * nothing here is committed or moved), runs `command` in a short-lived worktree, and its output and
 * the artifacts asked for (paths or globs: test reports, a build) come back, the files into this
 * worktree's scratch folder. A factory runs it through factory.runThere (as run_there did); your own
 * computers through machines.runThere. The worktree there goes afterwards unless `keep`.
 */

export interface RunOnPlaceOpts {
  readonly keep?: boolean;
  readonly timeoutSec?: number;
  readonly artifacts?: readonly string[];
}

export interface RunOnPlaceDeps {
  readonly places: Pick<TaskPlaces, 'resolve' | 'names'>;
  /** This daemon. */
  readonly local: MoveCaller;
  /** A link to one of your computers. */
  readonly link: <T>(placeId: string, work: (remote: MoveCaller) => Promise<T>) => Promise<T>;
  /** A factory's run (this daemon's factory.runThere: it sends the worktree and asks the factory). */
  readonly factoryRun: (factoryId: string, wsId: string, command: string, opts: RunOnPlaceOpts) => Promise<RunThereResult>;
  readonly hereName: () => string;
  /** The worktree's scratch folder here. */
  readonly scratchOf: (wsId: string) => string | undefined;
}

export interface RanOnPlace {
  readonly place: TaskPlace;
  readonly result: RunThereResult;
  /** Where the artifacts were saved here. */
  readonly saved: readonly string[];
}

/** A command's time on a computer of yours: the link waits ten minutes for one answer. */
export const COMPUTER_MAX_SEC = 540;

/** The place by name or id, never here: run it here with Bash. */
export function placeToRun(places: Pick<TaskPlaces, 'resolve' | 'names'>, want: string): TaskPlace {
  const at = needPlace(places as TaskPlaces, want);
  if (at === 'here') throw new Error('That is this computer: run the command here instead.');
  if (!at.online) throw new Error(`${at.name} is offline now. Places: ${places.names().join(', ')}.`);
  return at;
}

/** Your computer: the worktree sent there, then run in a short-lived worktree of its own. */
async function onComputer(d: RunOnPlaceDeps, place: TaskPlace, wsId: string, command: string, o: RunOnPlaceOpts): Promise<RunThereResult> {
  if (o.timeoutSec && o.timeoutSec > COMPUTER_MAX_SEC) throw new Error(`On a computer of yours a command runs up to ${COMPUTER_MAX_SEC} s. Ask for less, or use a factory.`);
  const check = (await d.local.call('workspaces.moveCheck', wsId)) as WorktreeCheck;
  const packed = (await d.local.call('workspaces.movePack', wsId, { to: place.name, snapshot: true })) as { token: string; chunks: number };
  return d.link(place.id, async (remote) => {
    await sendOver(d.local, remote, 'workspaces', packed, () => undefined, place.name);
    const ask = { token: packed.token, project: projectSent(check), from: d.hereName(), command, ...(o.keep ? { keep: true } : {}), ...(o.timeoutSec ? { timeoutSec: o.timeoutSec } : {}), ...(o.artifacts?.length ? { artifacts: o.artifacts } : {}) };
    return (await remote.call('machines.runThere', ask)) as RunThereResult;
  });
}

export async function runOnPlace(d: RunOnPlaceDeps, want: string, wsId: string, command: string, o: RunOnPlaceOpts = {}): Promise<RanOnPlace> {
  const place = placeToRun(d.places, want);
  const result = await (place.kind === 'factory' && place.factoryId ? d.factoryRun(place.factoryId, wsId, command, o) : onComputer(d, place, wsId, command, o)).catch((err: unknown) => Promise.reject(olderThere(err, place.name, place.kind)));
  const scratch = d.scratchOf(wsId);
  const saved = result.artifacts?.length && scratch ? await saveArtifacts(path.join(scratch, `from-${slugify(place.name) || 'there'}`), result.artifacts) : [];
  return { place, result, saved };
}

/** The output, and where the artifacts are, as the agent reads it. */
export function ranWords(r: RanOnPlace, command: string, root?: string): string {
  const { artifacts: _files, ...shown } = r.result;
  const base = runThereWords(r.place.name, command, shown);
  const rel = (p: string): string => (root ? path.relative(root, p) : p);
  const files = r.saved.length ? `\n\nArtifacts here: ${r.saved.map(rel).join(', ')}` : '';
  const skipped = r.result.skipped?.length ? `\nNot brought back: ${r.result.skipped.map((s) => `${s.path} (${s.why})`).join(', ')}` : '';
  return `${base}${files}${skipped}`;
}
