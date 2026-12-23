import { connect } from 'node:net';
import { type OpenLan, turnTailscaleOn } from '../companion/dial.js';
import { TailscaleReach } from '../daemon/reach/tailscale.js';

/** A TCP socket from this computer (the tailnet door's way, BLG-1582). */
export const nodeOpenLan: OpenLan = (host, port) => connect({ host, port });

/** How long one answer about the tailnet serves whoever asks next. */
const TAILNET_KEPT_MS = 5_000;

/**
 * `ask`, asked once for everyone who wants to know together, its answer kept `keepMs`. A factory that
 * stops answering fails every link to it at the same moment: each one asked `tailscale` for itself, and
 * hundreds of programs started together held the daemon's thread for seconds (BLG-1752).
 */
export function askedOnce(ask: () => Promise<boolean>, keepMs: number = TAILNET_KEPT_MS, now: () => number = Date.now): () => Promise<boolean> {
  let last: { readonly answer: Promise<boolean>; readonly until: number } | undefined;
  return () => {
    if (last && now() < last.until) return last.answer;
    const answer = ask();
    // Still being asked: shared however long it takes. Answered: kept a moment from then.
    const asked = { answer, until: Number.POSITIVE_INFINITY };
    last = asked;
    const settled = (until: number): void => {
      if (last === asked) last = { answer, until };
    };
    answer.then(
      () => settled(now() + keepMs),
      () => settled(0),
    );
    return answer;
  };
}

/** Whether this computer is on a tailnet now (Tailscale running and logged in). */
export const onTailnetHere: () => Promise<boolean> = askedOnce(() =>
  new TailscaleReach()
    .self()
    .then(() => true)
    .catch(() => false),
);

export { turnTailscaleOn };

/** On the tailnet and refused at the port: the computer answered, so it's Beluga there that doesn't run. */
const belugaNotRunning = (name: string): string => `Beluga isn’t running on ${name}. The computer is on and answers, but Beluga there is stopped or still starting. Start it there, or ask its administrator.`;

/** Why a locked factory's door didn't open, in plain words. */
export async function tailnetProblem(name: string, err: unknown, onTailnet: () => Promise<boolean> = onTailnetHere): Promise<string> {
  if (!(await onTailnet())) return turnTailscaleOn(name);
  if ((err as { code?: unknown } | undefined)?.code === 'ECONNREFUSED') return belugaNotRunning(name);
  const why = err instanceof Error ? err.message : String(err);
  return `${name} is locked to your company’s Tailscale and didn’t answer there (${why}). Check that you are logged in to Tailscale with your company account.`;
}
