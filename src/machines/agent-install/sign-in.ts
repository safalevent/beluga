import type { AgentSignInRun } from '../../shared/agent-installs.js';
import type { Live } from '../setup.js';

/**
 * An agent signed in from inside Beluga, with no terminal: its own program does it, in the background. First
 * the way that asks nothing of you (it opens its page in your browser and hears back by itself), over ACP's
 * `authenticate`. When there's no browser it can open, or you ask for it: its page as a link, and the code that
 * page shows, pasted in Beluga. Beluga never sees the account's token, and a pasted code is never kept or logged.
 */

export interface InAppSignIn {
  /** Its program here. */
  readonly bin: string;
  /** Starts its ACP server, and the method that opens the browser. */
  readonly browser: { readonly args: readonly string[]; readonly method: string };
  /** Prints a link, then reads a code. */
  readonly code: { readonly args: readonly string[]; readonly link: RegExp };
}

export interface SignInDeps {
  /** How `id` signs in from here; undefined: only in a terminal, or it isn't installed. */
  readonly how: (id: string) => InAppSignIn | undefined;
  readonly spawn: (file: string, args: readonly string[]) => Live;
  /** It signed in: every agent is asked again. */
  readonly signedIn: (id: string) => Promise<unknown>;
  /** How long you may take, and how long its program may take to print its link or check a code. */
  readonly youMs?: number;
  readonly itsMs?: number;
}

const YOU_MS = 10 * 60_000;
const ITS_MS = 60_000;

/** The answer to our request `id` in what an ACP server printed so far: true, its error, or not there yet. */
export function answerTo(out: string, id: number): true | { readonly error: string } | undefined {
  for (const line of out.split('\n')) {
    let said: { id?: unknown; result?: unknown; error?: { message?: unknown } };
    try {
      said = JSON.parse(line) as typeof said;
    } catch {
      continue;
    }
    if (said?.id !== id) continue;
    if (said.error) return { error: String(said.error.message ?? '') };
    if ('result' in said) return true;
  }
  return undefined;
}

export class AgentSignIns {
  private readonly runs = new Map<string, AgentSignInRun>();
  private readonly live = new Map<string, Live>();

  constructor(private readonly deps: SignInDeps) {}

  list(): readonly AgentSignInRun[] {
    return [...this.runs.values()];
  }

  /** Start one, or the one going on → whether Beluga can do it here. */
  start(id: string): boolean {
    const how = this.deps.how(id);
    if (!how) return false;
    if (!this.live.has(id)) this.inBrowser(id, how);
    return true;
  }

  /** The other way: its page as a link, and a code to paste. */
  useCode(id: string): void {
    const how = this.deps.how(id);
    if (how) this.withCode(id, how);
  }

  /** The code its page showed (or that page's whole address, which it takes too). */
  paste(id: string, code: string): void {
    const live = this.live.get(id);
    if (!live || this.runs.get(id)?.state !== 'code') return;
    this.runs.set(id, { id, state: 'checking' });
    this.within(id, live, this.deps.itsMs ?? ITS_MS, 'It took too long to check the code. Try again.');
    live.write(`${code.replace(/\s+/g, '')}\n`);
  }

  stop(id: string): void {
    this.end(id);
    this.runs.delete(id);
  }

  stopAll(): void {
    for (const id of [...this.live.keys()]) this.stop(id);
  }

  private end(id: string): void {
    const live = this.live.get(id);
    this.live.delete(id);
    live?.kill();
  }

  private fail(id: string, error: string): void {
    this.end(id);
    this.runs.set(id, { id, state: 'failed', error });
  }

  /** `live` is `id`'s sign-in for no longer than `ms` from now, unless something else is by then. */
  private within(id: string, live: Live, ms: number, late: string): void {
    const state = this.runs.get(id)?.state;
    setTimeout(() => this.live.get(id) === live && this.runs.get(id)?.state === state && this.fail(id, late), ms).unref?.();
  }

  private begin(id: string, run: AgentSignInRun, how: InAppSignIn, args: readonly string[]): Live {
    this.end(id);
    const live = this.deps.spawn(how.bin, args);
    this.live.set(id, live);
    this.runs.set(id, run);
    return live;
  }

  private inBrowser(id: string, how: InAppSignIn): void {
    const live = this.begin(id, { id, state: 'browser' }, how, how.browser.args);
    this.within(id, live, this.deps.youMs ?? YOU_MS, 'Nobody finished signing in. Try again when you’re ready.');
    const send = (n: number, method: string, params: object): void => live.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
    let out = '';
    let asked = false;
    live.onOut((text) => {
      if (this.live.get(id) !== live) return;
      out += text;
      if (!asked && answerTo(out, 1)) {
        asked = true;
        send(2, 'authenticate', { methodId: how.browser.method });
      }
      const said = asked ? answerTo(out, 2) : undefined;
      if (said === true) void this.done(id);
      // No browser it can open here, or its page didn't work out: the code still does.
      else if (said) this.withCode(id, how);
    });
    live.onExit(() => this.live.get(id) === live && this.withCode(id, how));
    send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'beluga', version: '1' } });
  }

  private withCode(id: string, how: InAppSignIn): void {
    const live = this.begin(id, { id, state: 'opening' }, how, how.code.args);
    this.within(id, live, this.deps.itsMs ?? ITS_MS, 'It didn’t give a sign-in link. Try again.');
    let out = '';
    live.onOut((text) => {
      if (this.live.get(id) !== live || this.runs.get(id)?.state !== 'opening') return;
      out += text;
      const url = how.code.link.exec(out)?.[0];
      if (!url) return;
      this.runs.set(id, { id, state: 'code', url });
      this.within(id, live, this.deps.youMs ?? YOU_MS, 'Nobody finished signing in. Try again when you’re ready.');
    });
    live.onExit((code) => {
      if (this.live.get(id) !== live) return;
      if (code === 0) return void this.done(id);
      this.fail(id, this.runs.get(id)?.state === 'checking' ? 'That code didn’t work. Codes work once and only for a few minutes: try again with a new one.' : 'Its sign-in didn’t start. Try again, or update the agent.');
    });
  }

  private async done(id: string): Promise<void> {
    this.end(id);
    this.runs.set(id, { id, state: 'checking' });
    await this.deps.signedIn(id).catch(() => undefined);
    if (this.runs.get(id)?.state === 'checking') this.runs.set(id, { id, state: 'done' });
  }
}
