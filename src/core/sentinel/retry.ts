import type { Run } from './model.js';

/**
 * Runs the network wasn't ready for (docs/sentinel.md §4, "Clock"): a Mac that just woke takes a
 * moment to get its Wi-Fi and DNS back, so the clock waits before it starts what's due, and a
 * scheduled run that couldn't reach a source or a service tries again before it counts as failed.
 */

/** After a wake, due runs wait this long for the network. */
export const WAKE_SETTLE_MS = 60_000;

/** A scheduled run that failed on the network tries again after these waits, one per try. */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 5 * 60_000];

/** Words a failure has when it couldn't reach something: DNS, refused or dropped connections, a source that didn't answer. */
const NETWORK =
  /didn[’']t answer|could not translate host|getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|socket hang up|fetch failed|network is unreachable|error connecting|connection to server|our connection to|connection (?:was )?(?:refused|reset|closed|timed out)|no route to host|offline/i;

/** Whether a failed run failed on the network (and another try may work). A time limit, a bad query or a script's own error is not. */
export function failedOnNetwork(run: Pick<Run, 'state' | 'why' | 'headline' | 'steps'>): boolean {
  if (run.state !== 'failed') return false;
  const words = [run.why, run.headline, ...run.steps.filter((st) => st.state === 'failed').map((st) => st.why)].filter(Boolean).join('\n');
  return NETWORK.test(words);
}

/** A scheduled run no model could do tries again after these: a model server takes longer to come back than Wi-Fi. */
export const MODEL_RETRY_DELAYS_MS: readonly number[] = [5 * 60_000, 15 * 60_000, 45 * 60_000];

/** The wait before try `attempt` (1 is the first retry); undefined when there are no tries left. */
export function retryDelay(attempt: number, delays: readonly number[] = RETRY_DELAYS_MS): number | undefined {
  return delays[attempt - 1];
}

/** "1 min", "5 min". */
export function delayWords(ms: number): string {
  return `${Math.max(1, Math.round(ms / 60_000))} min`;
}
