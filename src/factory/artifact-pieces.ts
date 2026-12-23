import { z } from 'zod';
import { MOVE_CHUNK } from '../core/move-transfer.js';
import type { MoveCaller } from '../machines/move-plan.js';
import { ARTIFACT_CAP, type Artifact, type ArtifactsOut } from './artifacts.js';

/**
 * How a run's artifacts travel (BLG-1781). One answer on a link holds only a few MB, so what fits
 * goes in the answer itself, and the rest waits on the place as a package. The computer that asked
 * fetches it in pieces (workspaces.moveChunk, as a move does) before it says the run is done.
 */

/** Artifacts in the answer itself, as base64 characters: under a factory link's limit, with room for the output. */
export const INLINE_CHARS = 2.5 * 1024 * 1024;

/** Artifacts that wait on the place to be fetched. */
export interface ArtifactsLater {
  readonly token: string;
  readonly chunks: number;
  readonly paths: readonly string[];
}

/** What a run's answer says about the artifacts asked for. */
export interface ArtifactsAnswer {
  readonly artifacts?: readonly Artifact[];
  readonly skipped?: ArtifactsOut['skipped'];
  readonly later?: ArtifactsLater;
}

/** Keeps a package here to be fetched (WorktreeMover.sendPackage). */
export type HoldPackage = (pkg: unknown) => { readonly token: string; readonly chunks: number };

/** A Beluga from before pieces doesn't know `later`: it shows these as not brought back. */
const NEEDS_UPDATE = 'too big for the Beluga that asked: update it';

const Package = z.object({ files: z.array(z.object({ path: z.string().min(1).max(4096), data: z.string(), size: z.number().int().min(0) })).max(ARTIFACT_CAP.files) });
/** Never more pieces than the promised sizes need (base64, and some room for the names). */
const MAX_CHUNKS = Math.ceil((ARTIFACT_CAP.totalBytes * 4) / 3 / MOVE_CHUNK) + 2;

/** On the place: what fits in the answer, and the rest held to be fetched. */
export function answerArtifacts(got: ArtifactsOut, hold: HoldPackage): ArtifactsAnswer {
  const now: Artifact[] = [];
  const rest: Artifact[] = [];
  let chars = 0;
  for (const f of got.files) {
    if (chars + f.data.length > INLINE_CHARS) rest.push(f);
    else {
      chars += f.data.length;
      now.push(f);
    }
  }
  const later = rest.length ? { ...hold({ files: rest }), paths: rest.map((f) => f.path) } : undefined;
  const skipped = [...got.skipped, ...rest.map((f) => ({ path: f.path, why: NEEDS_UPDATE }))];
  return { artifacts: now, ...(skipped.length ? { skipped } : {}), ...(later ? { later } : {}) };
}

async function fetchLater(remote: MoveCaller, later: ArtifactsLater): Promise<readonly Artifact[]> {
  if (!Number.isInteger(later.chunks) || later.chunks < 1 || later.chunks > MAX_CHUNKS) throw new Error('it is bigger than a run may bring back');
  const parts: string[] = [];
  for (let n = 0; n < later.chunks; n++) parts.push(String(await remote.call('workspaces.moveChunk', later.token, n)));
  return Package.parse(JSON.parse(parts.join(''))).files;
}

/** Here, while the link is open: the artifacts that wait there fetched. The run is done, so its output comes even when they don't. */
export async function bringLater<R extends ArtifactsAnswer>(remote: MoveCaller, result: R): Promise<R> {
  const { later, ...rest } = result;
  if (!later) return result;
  const waited = new Set(later.paths);
  const others = (result.skipped ?? []).filter((s) => !waited.has(s.path));
  const { skipped: _skipped, ...base } = rest;
  try {
    const files = await fetchLater(remote, later);
    return { ...base, artifacts: [...(result.artifacts ?? []), ...files], ...(others.length ? { skipped: others } : {}) } as unknown as R;
  } catch (err) {
    const why = `it didn’t come over: ${err instanceof Error ? err.message : String(err)}`;
    return { ...base, skipped: [...others, ...later.paths.map((path) => ({ path, why }))] } as unknown as R;
  }
}
