import type { DomainState } from '../../store.js';
import { runBehind } from '../run-behind.js';
import type { TriggerEvent } from './types.js';

/**
 * The loop guard for what happens outside Beluga (docs/sentinel.md §1): a whale writes on GitHub and
 * in Linear with your own account, so its comment looks like yours. What your account did while a run
 * was going is taken for that run's: a whale never starts itself with it, nor one that led to it.
 */

/** What a run did last shows there a moment later, and the two clocks differ a little. */
const AFTER_MS = 60_000;
const BEFORE_MS = 5_000;

/** The run your account's doing at `at` came from, for the whale that would start with it; undefined: it was you. */
export function runAt(st: Pick<DomainState, 'sentinel'>, sentinelId: string, at: number, now: number): TriggerEvent['from'] {
  const going = st.sentinel.runs.filter((r) => r.state !== 'queued' && r.state !== 'skipped' && at >= r.startedAt - BEFORE_MS && at <= (r.endedAt ?? now) + AFTER_MS);
  const run = going.find((r) => r.sentinelId === sentinelId) ?? going.find((r) => r.chain?.includes(sentinelId)) ?? going.at(-1);
  return run && { sentinelId: run.sentinelId, runId: run.id };
}

/** The run that made a pull request or a branch of a project (its worktree); undefined: none did. */
export function runOfPr(st: DomainState, projectId: string | undefined, made: { readonly number?: number; readonly branch?: string } | undefined): TriggerEvent['from'] {
  if (!made) return undefined;
  const places = st.projects.find((p) => p.id === projectId)?.workspaces.filter((w) => w.kind === 'worktree') ?? [];
  const place = places.find((w) => (made.number !== undefined && st.prs[w.id]?.number === made.number) || (made.branch !== undefined && w.branch === made.branch));
  const mark = place && runBehind(st, `ws:${place.id}`);
  return mark?.id ? { sentinelId: mark.id, ...(mark.runId ? { runId: mark.runId } : {}) } : undefined;
}
