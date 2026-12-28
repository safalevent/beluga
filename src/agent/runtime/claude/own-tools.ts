import { createHash, randomUUID } from 'node:crypto';
import { type IncomingMessage, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type McpServerStatus, type Options, query } from '@anthropic-ai/claude-agent-sdk';
import { type ControlChannel, sdkMcpCall } from '../../../mcp-apps/adapters/sdk-mcp-call.js';
import { normalizeServer, splitMcpToolName } from '../../../mcp-apps/domain/tool-name.js';
import type { AppToolResult } from '../../../shared/mcp-apps.js';
import { claudeExecutable } from '../../claude-code.js';
import { shortCallSpawn } from './claude-process.js';
import type { OwnTool, OwnToolList, OwnTools } from '../../own-tools.js';
import { onSignIn } from '../routing-env.js';
import type { SignInEnv } from '../types.js';
import { isChromeTool } from '../../chrome.js';
import { type ChromeHere, chromeHere } from './chrome-here.js';
import type { Picked } from './chrome-picks.js';
import { KeptSessions } from './kept-sessions.js';
import { ownerMcpEntries } from './owner-mcp.js';

/**
 * Your MCP servers' tools with their descriptions and input schemas, and calls to them, in one Claude
 * Code session that never reaches a model (BLG-1703). Claude Code says only its tools' names to
 * the SDK. It writes the rest into its request to the model, so this session's API address is a
 * loopback server of ours: one message makes it send the request, we read `tools` off it and refuse
 * it. Nothing is asked of a model, and nothing else of the request is read or kept.
 */

/** How long your servers get to start. */
const SETTLE_MS = 12_000;
/** claude.ai connectors are listed only once your account answered, a second or two after the start. */
const CONNECTORS_MS = 3_000;
const POLL_MS = 500;
const DEFINITIONS_MS = 15_000;
/** An agent on a slow local model thinks for minutes between two calls. */
const KEEP_MS = 10 * 60_000;
/** Servers that were down are tried again after this long. */
const RETRY_MS = 30_000;
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;

export interface ToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly input_schema?: Readonly<Record<string, unknown>>;
}

/** The parts of the session this uses (a fake one in tests). */
export interface ToolsSession {
  statuses(): Promise<readonly McpServerStatus[]>;
  /** Every connected server's tools, as they are now. */
  definitions(): Promise<readonly ToolDefinition[]>;
  /** Try a server that is down again. */
  reconnect(name: string): Promise<void>;
  readonly channel: ControlChannel;
  close(): void;
}
export type OpenToolsSession = (cwd: string, servers: NonNullable<Options['mcpServers']>, env: Readonly<Record<string, string | undefined>>, chrome: boolean) => ToolsSession;

export function claudeToolsSession(claudePath?: string, signInEnv?: SignInEnv): OpenToolsSession {
  return (cwd, mcpServers, env, chrome) => {
    const api = definitionsServer();
    let wake: () => void = () => undefined;
    let due = 0;
    const messages = (async function* () {
      for (;;) {
        if (!due) await new Promise<void>((r) => (wake = r));
        due = 0;
        yield { type: 'user' as const, message: { role: 'user' as const, content: 'List your tools.' }, parent_tool_use_id: null, session_id: '' };
      }
    })();
    let q: (ReturnType<typeof query> & ControlChannel) | undefined;
    let closed = false;
    const started = api.url.then((url) => {
      if (closed) throw new Error('Closed.');
      q = query({ prompt: messages, options: { cwd, settingSources: [], persistSession: false, tools: [], mcpServers: withRealApi(mcpServers, env), ...(chrome ? { extraArgs: { chrome: null } } : {}), env: apiHere(env, signInEnv?.(), url), ...claudeExecutable(claudePath), ...shortCallSpawn() } }) as ReturnType<typeof query> & ControlChannel;
      // Read to its end, or its answers don't come; how it ends says nothing.
      void (async () => {
        for await (const _ of q!) void _;
      })().catch(() => undefined);
      return q;
    });
    started.catch(() => undefined);
    return {
      statuses: async () => (await started).mcpServerStatus(),
      definitions: () => {
        const next = api.next();
        due++;
        wake();
        return next;
      },
      reconnect: async (name) => (await started).reconnectMcpServer(name),
      channel: { request: async (req) => (await started).request(req) },
      close: () => {
        closed = true;
        q?.close();
        api.close();
      },
    };
  };
}

/** How your Claude Code itself is signed in here, and where it keeps that. */
const OWN_SIGN_IN = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_.*)$/;
const REAL_API = 'https://api.anthropic.com';

/** Its environment: no other model provider, and our address as the API's (never through a proxy). */
function apiHere(env: Readonly<Record<string, string | undefined>>, signIn: Readonly<Record<string, string>> | undefined, url: string): Record<string, string> {
  const own = signIn ?? Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && OWN_SIGN_IN.test(e[0])));
  const direct = [env.NO_PROXY ?? env.no_proxy, '127.0.0.1'].filter(Boolean).join(',');
  return onSignIn('claude', env, { ...own, ANTHROPIC_BASE_URL: url, ENABLE_TOOL_SEARCH: 'false', NO_PROXY: direct, no_proxy: direct });
}

/** A server that itself talks to Claude keeps its own way there: our address is only the session's. */
function withRealApi(servers: NonNullable<Options['mcpServers']>, env: Readonly<Record<string, string | undefined>>): NonNullable<Options['mcpServers']> {
  return Object.fromEntries(Object.entries(servers).map(([name, c]) => [name, 'command' in c ? { ...c, env: { ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL || REAL_API, ...c.env } } : c]));
}

/** The API that session talks to: on this computer only, at an address nobody can guess. */
function definitionsServer(): { readonly url: Promise<string>; next(): Promise<readonly ToolDefinition[]>; close(): void } {
  const secret = randomUUID();
  let waiting: ((tools: readonly ToolDefinition[]) => void)[] = [];
  const server: Server = createServer((req, res) => {
    void bodyOf(req)
      .then((body) => {
        const tools = req.method === 'POST' && req.url?.startsWith(`/${secret}/v1/messages`) ? toolsIn(body) : [];
        if (!tools.length) return;
        const heard = waiting;
        waiting = [];
        for (const tell of heard) tell(tools);
      })
      .catch(() => undefined)
      .finally(() => res.writeHead(400, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"invalid_request_error","message":"No model answers here."}}'));
  });
  const url = new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${secret}`));
  });
  server.unref();
  return {
    url,
    next: () => new Promise((resolve) => void waiting.push(resolve)),
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_REQUEST_BYTES) throw new Error('Too big.');
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

function toolsIn(body: string): ToolDefinition[] {
  const { tools } = JSON.parse(body) as { tools?: unknown };
  return Array.isArray(tools) ? tools.filter((t): t is ToolDefinition => typeof (t as ToolDefinition | null)?.name === 'string' && (t as ToolDefinition).name.startsWith('mcp__')) : [];
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref());

/** Beluga's own tools, set up as a server of yours: they have a way in of their own, with its own cards. */
const isBeluga = (s: McpServerStatus): boolean => /^beluga\b/i.test(s.serverInfo?.name ?? '') || /(^|[:_ ])beluga$/i.test(s.name);

export interface ClaudeOwnToolsOptions {
  /** Where Claude Code starts: servers set for this folder count as yours everywhere. */
  readonly cwd: string;
  readonly ownEnv?: (cwd: string) => Readonly<Record<string, string>>;
  readonly home?: string;
  readonly settleMs?: number;
  readonly connectorsMs?: number;
  readonly pollMs?: number;
  readonly definitionsMs?: number;
}

interface Listed {
  readonly at: number;
  /** Servers down that may come up by themselves. */
  readonly down: readonly string[];
  readonly list: OwnToolList;
}
interface Kept {
  readonly session: ToolsSession;
  /** Each server's settings, as a hash. */
  readonly setups: ReadonlyMap<string, string>;
  /** Keeps its Chrome steps on this computer's Chrome (BLG-1785); one elsewhere is never picked here, as no card asks for it (BLG-1789). */
  readonly chrome: ChromeHere;
  listed?: Promise<Listed>;
  close(): void;
}

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

export class ClaudeOwnTools implements OwnTools {
  private readonly kept = new KeptSessions<Kept>(KEEP_MS);
  /** Raised for a new session, while the one before ends its calls. */
  private round = 0;

  constructor(
    private readonly open: OpenToolsSession,
    private readonly opts: ClaudeOwnToolsOptions,
  ) {}

  list(projects: readonly string[], chrome: boolean, retry = false): Promise<OwnToolList> {
    return this.use(projects, chrome, async (kept) => {
      const had = await this.listed(kept);
      if (!retry || !had.down.length || Date.now() - had.at < RETRY_MS) return had.list;
      // In the same session, so what others do in it (Chrome's tabs, a call) goes on.
      const again = Promise.allSettled(had.down.map((name) => kept.session.reconnect(name))).then(() => this.listNow(kept));
      kept.listed = again.catch(() => ({ ...had, at: Date.now() }));
      return (await kept.listed).list;
    });
  }

  async call(projects: readonly string[], chrome: boolean, tool: OwnTool, input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<AppToolResult> {
    // A call that failed ends here, not the session: other calls run in it.
    const done = await this.use(projects, chrome, async (kept): Promise<{ readonly result: AppToolResult } | { readonly failed: unknown }> => {
      try {
        await orAborted(this.listed(kept), signal);
        if (setupOf(kept, tool.server) !== tool.setup) throw new Error('That server is set up otherwise now.');
        const onChrome = isChromeTool(tool.name);
        const astray = onChrome ? await orAborted(kept.chrome.before(tool.name, input), signal) : undefined;
        if (astray) return { result: { content: [{ type: 'text', text: astray }], isError: true } };
        const result = await orAborted(sdkMcpCall(kept.session.channel, tool.server, tool.name.slice(`mcp__${normalizeServer(tool.server)}__`.length), input), signal);
        const said = onChrome ? await kept.chrome.after(tool.name, input, JSON.stringify(result.content), result.isError === true) : undefined;
        return { result: said ? { ...result, content: [...result.content, { type: 'text', text: said }] } : result };
      } catch (failed) {
        return { failed };
      }
    });
    if ('failed' in done) throw done.failed;
    return done.result;
  }

  /** You signed in to a server: the next list sees it. */
  fresh(): void {
    this.round++;
  }

  private use<T>(projects: readonly string[], chrome: boolean, work: (kept: Kept) => Promise<T>): Promise<T> {
    const env = { ...process.env, ...this.opts.ownEnv?.(this.opts.cwd) };
    const entries = ownerMcpEntries([this.opts.cwd, ...projects], env, this.opts.home);
    const key = JSON.stringify([this.round, chrome, entries.map((e) => [e.name, e.config])]);
    return this.kept.use(
      key,
      () => {
        const session = this.open(this.opts.cwd, Object.fromEntries(entries.map((e) => [e.name, e.config])), env, chrome);
        let picked: Picked | undefined;
        const here = chromeHere(session.channel, { get: () => picked, set: (to) => void (picked = to) }, { computer: 'the user’s computer' });
        return { session, chrome: here, setups: new Map(entries.map((e) => [e.name, hash(e.config)])), close: () => session.close() };
      },
      work,
    );
  }

  private listed(kept: Kept): Promise<Listed> {
    return (kept.listed ??= this.listNow(kept));
  }

  private async listNow(kept: Kept): Promise<Listed> {
    const { session } = kept;
    const statuses = (await this.settle(session)).filter((s) => !isBeluga(s));
    const up = statuses.filter((s) => s.status === 'connected');
    const definitions = up.some((s) => s.tools?.length) ? await this.definitions(session) : [];
    const names = up.map((s) => s.name);
    const tools = definitions.flatMap((d): OwnTool[] => {
      const at = splitMcpToolName(d.name, names);
      if (!at) return [];
      const said = up.find((s) => s.name === at.server)?.tools?.find((t) => normalizeServer(t.name) === at.tool);
      return [{ name: d.name, server: at.server, setup: setupOf(kept, at.server), description: d.description ?? '', input: d.input_schema ?? {}, readOnly: said?.annotations?.readOnly === true && said.annotations.destructive !== true }];
    });
    const without = statuses.filter((s) => s.status !== 'connected').map((s) => ({ server: s.name, status: s.status }));
    const down = without.filter((s) => s.status === 'pending' || s.status === 'failed').map((s) => s.server);
    return { at: Date.now(), down, list: { tools, without } };
  }

  private definitions(session: ToolsSession): Promise<readonly ToolDefinition[]> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Claude Code didn’t list its tools.')), this.opts.definitionsMs ?? DEFINITIONS_MS);
    });
    return Promise.race([session.definitions(), late]).finally(() => clearTimeout(timer));
  }

  private async settle(session: ToolsSession): Promise<readonly McpServerStatus[]> {
    const start = Date.now();
    for (;;) {
      const statuses = await session.statuses();
      const past = Date.now() - start;
      if (past >= (this.opts.settleMs ?? SETTLE_MS) || (past >= (this.opts.connectorsMs ?? CONNECTORS_MS) && !statuses.some((s) => s.status === 'pending'))) return statuses;
      await sleep(this.opts.pollMs ?? POLL_MS);
    }
  }
}

/** A connector of claude.ai, and Chrome, have no settings here: their name says which they are. */
const setupOf = (kept: Kept, server: string): string => kept.setups.get(server) ?? hash(server);

/** What it comes to, or an end at once when aborted. */
function orAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new Error('Stopped.'));
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}
