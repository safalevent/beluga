import { randomBytes } from 'node:crypto';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostName, isLoopbackAddress } from '../../daemon/web.js';
import type { PluginEvent } from './model.js';
import { MAX_VALUE } from './shared-store.js';

/**
 * A plugin's programs and its team's data (docs/plugins.md, "From a program"): plain HTTP and JSON on
 * this computer, for any language. A program gets an address and a token for the project it runs for;
 * both end with it.
 *
 * - `POST /<call>` with `{"args": [...]}` → `{"value": …}` or `{"error": "…"}` (the calls of calls.ts).
 * - `GET /events?after=<n>` waits for what happens → `{"next": n, "events": [...]}`. The first time,
 *   without `after`, it answers at once with where to go on from.
 *
 * A web page can't use it: it answers no page's preflight, and names no origin.
 */

const HOST = '127.0.0.1';
const MAX_BODY = MAX_VALUE + 64 * 1024;
const WAIT_MS = 25_000;
const KEEP = 500;

interface Access {
  readonly plugin: string;
  readonly project?: string | undefined;
}
interface Kept {
  readonly n: number;
  readonly event: PluginEvent;
}

export interface ProgramApiDeps {
  /** Whether a plugin may use it at all. */
  readonly may: (plugin: string) => boolean;
  readonly call: (from: Access & { readonly via: string }, name: string, args: readonly unknown[]) => Promise<unknown>;
  readonly waitMs?: number;
}

export class ProgramApi {
  private server: Server | undefined;
  private opening: Promise<number> | undefined;
  private readonly tokens = new Map<string, Access>();
  private events: readonly Kept[] = [];
  private last = 0;
  private readonly waiting = new Set<() => void>();

  constructor(private readonly deps: ProgramApiDeps) {}

  async open(plugin: string, project?: string): Promise<{ readonly url: string; readonly token: string } | undefined> {
    if (!this.deps.may(plugin)) return undefined;
    const port = await (this.opening ??= this.listen());
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(token, { plugin, project });
    return { url: `http://${HOST}:${port}`, token };
  }

  closeTokens(plugin: string): void {
    for (const [token, t] of this.tokens) if (t.plugin === plugin) this.tokens.delete(token);
    this.wake();
  }

  /** Something happened in a plugin's data: programs of its that wait hear it. */
  hear(event: PluginEvent): void {
    if (![...this.tokens.values()].some((t) => t.plugin === event.plugin)) return;
    this.events = [...this.events, { n: ++this.last, event }].slice(-KEEP);
    this.wake();
  }

  close(): void {
    this.tokens.clear();
    this.wake();
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = undefined;
    this.opening = undefined;
  }

  private wake(): void {
    for (const w of [...this.waiting]) w();
  }

  private listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => void this.request(req, res).catch(() => res.destroy()));
      server.on('clientError', (_err, socket) => socket.destroy());
      server.once('error', reject);
      server.listen(0, HOST, () => {
        this.server = server;
        server.unref();
        resolve((server.address() as AddressInfo).port);
      });
    });
  }

  private async request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: object): void => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    // A page in a browser always says where it is from when it writes, and another name for this address is a trick.
    if (hostName(req.headers.host) !== HOST || !isLoopbackAddress(req.socket.remoteAddress) || req.headers.origin !== undefined) return send(403, { error: 'Not here' });
    const token = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1];
    const access = token ? this.tokens.get(token) : undefined;
    if (!access || !token) return send(401, { error: 'Use the token in BELUGA_API_TOKEN. It ends with the program.' });
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    const via = `program:${token.slice(0, 12)}`;
    if (req.method === 'GET' && url.pathname === '/events') return send(200, await this.next(access, token, via, url.searchParams.get('after'), req));
    if (req.method !== 'POST') return send(405, { error: 'POST /<call>, or GET /events' });
    const body = await readBody(req);
    if (body === undefined) return send(413, { error: `A call may have ${MAX_BODY / 1024} KB` });
    let args: unknown;
    let project: unknown;
    try {
      ({ args = [], project } = (body.trim() ? JSON.parse(body) : {}) as { args?: unknown; project?: unknown });
    } catch {
      return send(400, { error: 'The body is not JSON' });
    }
    if (!Array.isArray(args)) return send(400, { error: '"args" is a list' });
    // One that runs for the computer says which project; one that runs for a project has only that one.
    const at = access.project ?? (typeof project === 'string' ? project : undefined);
    if (access.project && project !== undefined && project !== access.project) return send(403, { error: 'This program runs for another project' });
    try {
      send(200, { value: (await this.deps.call({ plugin: access.plugin, project: at, via }, url.pathname.slice(1).replaceAll('/', '.'), args)) ?? null });
    } catch (err) {
      send(400, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async next(access: Access, token: string, via: string, after: string | null, req: IncomingMessage): Promise<object> {
    const from = after === null || !/^\d{1,15}$/.test(after) ? undefined : Number(after);
    if (from === undefined) return { next: this.last, events: [] };
    const news = (): readonly Kept[] => this.events.filter((k) => k.n > from && k.event.plugin === access.plugin && (!access.project || k.event.project === access.project) && k.event.via !== via);
    // Some are gone (it was away for long), or Beluga started again: it reads all of it anew.
    const missed = from > this.last || (this.events[0] !== undefined && from < this.events[0].n - 1);
    if (!missed && !news().length) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          this.waiting.delete(look);
          req.off('close', done);
          resolve();
        };
        const look = (): void => void (news().length || !this.tokens.has(token) ? done() : undefined);
        const timer = setTimeout(done, this.deps.waitMs ?? WAIT_MS);
        this.waiting.add(look);
        req.on('close', done);
      });
    }
    return { next: this.last, events: news().map(({ event: { kind, project, data } }) => ({ kind, project, data })), ...(missed ? { missed: true } : {}) };
  }
}

function readBody(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (d: Buffer) => {
      size += d.length;
      if (size > MAX_BODY) {
        resolve(undefined);
        req.pause();
      } else parts.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}
