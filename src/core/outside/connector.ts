import type { OutsideLink } from './model.js';

/** What each app's connector is to the service, and the web calls they share. */

/** A message somebody wrote to a whale, its writer checked by the app's own user id. */
export interface Heard {
  /** The message's own id in that app. */
  readonly key: string;
  /** The conversation, by the app's id: who was talked to last is kept for it. */
  readonly place: string;
  /** What was said, after the mention or /whale: it may start with a name. */
  readonly said: string;
  readonly who: string;
  readonly owner: boolean;
  /** In words ("acme/web#12"). */
  readonly where?: string;
  readonly url?: string;
  /** What was said there before it: read only when its owner asks. */
  readonly thread?: () => Promise<string | undefined>;
  /** How to start a message to one there ("/whale"). */
  readonly how: string;
  /** Post the answer. `whale`: who wrote it (none: Beluga itself). */
  readonly post: (text: string, whale?: string) => Promise<void>;
  /** Where the answer goes, as another computer can be told it (Connector.postTo). */
  readonly to: unknown;
  /** Whether a whale answered it already: two computers that can't hear each other may both have read it. */
  readonly answered?: () => Promise<boolean>;
  /** Show there that an answer is on its way → stop. */
  readonly working?: () => () => void;
}

export interface Connector {
  start(): void;
  stop(): void;
  /** What it listens to may have changed (GitHub's repositories). */
  update?(): void;
  /** Post an answer to a message another computer heard (`to`: its Heard.to), also while this one doesn't listen. */
  postTo(to: unknown, text: string, whale?: string): Promise<void>;
}

export interface ConnectorDeps {
  readonly now: () => number;
  readonly heard: (h: Heard) => void;
  readonly state: (link: Extract<OutsideLink, 'connecting' | 'listening' | 'error'>, error?: string) => void;
  /** For the black box: Beluga's words, never a token. */
  readonly log: (line: string) => void;
}

/** What went wrong, in Beluga's own words: a service's could quote a token or an address that holds one. */
export class OutsideError extends Error {
  constructor(
    message: string,
    /** The token is wrong: no point in trying again. */
    readonly fatal = false,
    /** It asked to wait: nothing arrived, and it may be sent again. */
    readonly later = false,
  ) {
    super(message);
  }
}

export type WebFetch = (url: string, init: { readonly method: string; readonly headers: Record<string, string>; readonly body?: string; readonly signal: AbortSignal }) => Promise<{ readonly status: number; readonly headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export interface Answered {
  readonly status: number;
  readonly body: unknown;
}

export interface CallOptions {
  readonly fetch: WebFetch;
  readonly name: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number;
  /** Seconds to wait, as the service says it in the body of a 429. */
  readonly waitIn?: (body: unknown) => number | undefined;
  /** Send again after a cut line or a 5xx: not for a post, which may have arrived. */
  readonly again?: boolean;
}

const TRIES = 4;
const LONGEST_WAIT_S = 60;

export const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener('abort', done, { once: true });
  });

/** One call: a 429 waits as long as it is told to. → any other answer, for the caller to read. */
export async function call(url: string, o: CallOptions): Promise<Answered> {
  for (let n = 1; ; n++) {
    const last = n >= TRIES;
    const timeout = AbortSignal.timeout(o.timeoutMs ?? 20_000);
    let res: Awaited<ReturnType<WebFetch>>;
    try {
      res = await o.fetch(url, {
        method: o.method ?? 'POST',
        headers: { ...(o.body === undefined ? {} : { 'content-type': 'application/json' }), ...o.headers },
        ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
        signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout,
      });
    } catch {
      if (o.signal?.aborted) throw new OutsideError('Stopped');
      if (last || !o.again) throw new OutsideError(`Couldn’t reach ${o.name}`);
      await pause(1000 * 2 ** n, o.signal);
      continue;
    }
    const body = await res.json().catch(() => undefined);
    if (res.status === 429 && !last) {
      const told = o.waitIn?.(body) ?? Number(res.headers.get('retry-after') ?? Number.NaN);
      if (Number.isFinite(told) && told > LONGEST_WAIT_S) throw new OutsideError(`${o.name} asked Beluga to slow down`, false, true);
      await pause(Math.max(0.25, Number.isFinite(told) ? told : 2 ** n) * 1000, o.signal);
      if (o.signal?.aborted) throw new OutsideError('Stopped');
      continue;
    }
    if (res.status >= 500 && o.again && !last) {
      await pause(1000 * 2 ** n, o.signal);
      continue;
    }
    if (res.status === 429) throw new OutsideError(`${o.name} asked Beluga to slow down`, false, true);
    if (res.status >= 500) throw new OutsideError(`${o.name} had a problem answering`);
    return { status: res.status, body };
  }
}

export const said = (err: unknown): string => (err instanceof OutsideError ? err.message : 'Something went wrong');
