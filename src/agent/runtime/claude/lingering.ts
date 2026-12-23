/**
 * Claude Code processes whose run has returned and that only still write the suggested next message
 * (BLG-1799). It comes about a second after the answer, so the turn ends without it. One session
 * belongs to one Claude Code at a time: the next run on it stops the one that lingers first.
 */

/** A suggestion that isn't there by then isn't coming (Claude Code says nothing when it has none). */
const SUGGESTION_MS = 10_000;
/** Told to stop and still there after this: killed. Usually it takes about half a second. */
const STOP_MS = 3_000;

interface Stops {
  /** Drop the suggestion and exit. */
  readonly cancel: () => void;
  readonly kill: () => void;
}

export interface Lingering {
  /** Told to stop: what it still says is old. */
  readonly cancelled: boolean;
  /** Its process is gone. */
  ended(): void;
}

const bySession = new Map<string, () => Promise<void>>();

export function keepLingering(session: string, { cancel, kill }: Stops): Lingering {
  let cancelled = false;
  let killing: NodeJS.Timeout | undefined;
  let gone: () => void = () => undefined;
  const exited = new Promise<void>((resolve) => (gone = resolve));
  const stop = (): Promise<void> => {
    if (!cancelled) {
      cancelled = true;
      cancel();
      // Killed, it counts as gone, whether or not its stream says so.
      killing = setTimeout(() => {
        kill();
        ended();
      }, STOP_MS);
    }
    return exited;
  };
  const late = setTimeout(() => void stop(), SUGGESTION_MS);
  late.unref();
  const ended = (): void => {
    clearTimeout(late);
    clearTimeout(killing);
    if (bySession.get(session) === stop) bySession.delete(session);
    gone();
  };
  bySession.set(session, stop);
  return {
    get cancelled() {
      return cancelled;
    },
    ended,
  };
}

/** Before a run on `session`: the Claude Code that lingers on it, if any, stops and is gone. */
export async function settleLingering(session: string): Promise<void> {
  await bySession.get(session)?.();
}
