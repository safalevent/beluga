import { randomBytes } from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { type ExternalAgent, externalRequester } from '../core/trust.js';
import { ExternalListener } from './adapters/http.js';
import { type AskOwner, type ExternalToolDef, type HeldCard, type ToolDeps, callTool, dropHeldCards, mcpServerForGrant } from './adapters/mcp-tools.js';
import type { Grant } from './domain/grant.js';
import type { AuditLog } from './ports/audit-log.js';

/**
 * Your plugins' own line to Beluga's tools (docs/plugins.md, "Work with Beluga from a program"): the
 * tools an agent from outside gets, without the outside. No server to turn on, no pairing and no card
 * to let it in: turning the plugin on was the yes. A program gets an address and a token for the
 * project it runs for; both end with the plugin. What it does is in the same log, under its name, and
 * its runs carry that name.
 *
 * With the `beluga` ability it acts at Full, and what your own card would ask with an Always is
 * settled by that yes. What asks every time (deletes, a push, a setting) still asks you. With only
 * `chats` it acts at Trusted: its runs ask you before a command.
 */

/** A plugin that is on, as far as this line goes. Undefined: it is off, or has neither ability. */
export interface PluginOnLine {
  readonly name: string;
  readonly level: Extract<Grant['level'], 'trusted' | 'full'>;
}

export interface PluginLineDeps {
  readonly plugin: (id: string) => PluginOnLine | undefined;
  readonly tools: readonly ExternalToolDef[];
  readonly audit: AuditLog;
  /** Your card, for what asks each time. */
  readonly ask: AskOwner;
  readonly stopWork: (grantId: string) => boolean;
  readonly starting?: () => boolean;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

const PREFIX = 'plugin:';
/** Who a plugin is in the log, on its runs and on its cards. */
export const pluginAgentId = (plugin: string): string => `${PREFIX}${plugin}`;
const pluginOf = (grantId: string): string | undefined => (grantId.startsWith(PREFIX) ? grantId.slice(PREFIX.length) : undefined);

export class PluginLine {
  private listener?: ExternalListener;
  private opening?: Promise<number>;
  private readonly tokens = new Map<string, { readonly plugin: string; readonly project?: string }>();
  private readonly always = new Set<string>();
  private readonly cards = new Map<string, HeldCard>();

  constructor(private readonly deps: PluginLineDeps) {}

  /** An address and a token for a program of a plugin, for one project (or all, for one that runs for the computer). Undefined when the plugin may not. */
  async open(plugin: string, project?: string): Promise<{ readonly url: string; readonly token: string } | undefined> {
    if (!this.deps.plugin(plugin)) return undefined;
    const port = await (this.opening ??= this.listen());
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(token, { plugin, ...(project !== undefined ? { project } : {}) });
    return { url: `http://127.0.0.1:${port}/mcp`, token };
  }

  /** Its programs stopped (a reload): their tokens end. What it started goes on. */
  closeTokens(plugin: string): void {
    for (const [token, t] of this.tokens) if (t.plugin === plugin) this.tokens.delete(token);
  }

  /** It was turned off: its tokens end, its cards go, and its runs stop, as an outside agent's do when its grant ends. */
  drop(plugin: string): void {
    this.closeTokens(plugin);
    const id = pluginAgentId(plugin);
    for (const key of this.always) if (key.startsWith(`${id} `)) this.always.delete(key);
    dropHeldCards(this.cards, id);
    this.deps.stopWork(id);
  }

  /** One tool, for a page of the plugin. Throws with the reason when it is refused. */
  async call(plugin: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const grant = this.grant(plugin);
    const def = this.deps.tools.find((t) => t.name === tool);
    if (!grant || !def) throw new Error('This plugin may not do that');
    const r: CallToolResult = await callTool(def, args, grant, this.toolDeps());
    const text = r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
    const value = JSON.parse(text) as unknown;
    if (r.isError) throw new Error((value as { message?: string }).message ?? 'It failed');
    return value;
  }

  /** Who stands behind a run a plugin asked for (core/trust.ts): read each time, so one that was turned off counts at the next step. */
  lookup(requester: string): ExternalAgent | undefined {
    const plugin = requester.startsWith(externalRequester(PREFIX)) ? pluginOf(requester.slice(externalRequester('').length)) : undefined;
    const p = plugin === undefined ? undefined : this.deps.plugin(plugin);
    return p && { name: p.name, level: p.level };
  }

  async stop(): Promise<void> {
    this.tokens.clear();
    await this.opening?.catch(() => undefined);
    await this.listener?.close();
    this.listener = undefined;
    this.opening = undefined;
  }

  private grant(plugin: string, project?: string): Grant | undefined {
    const p = this.deps.plugin(plugin);
    return p && { id: pluginAgentId(plugin), name: p.name, clientId: 'plugin', redirectHost: 'localhost', route: 'local', level: p.level, projects: project === undefined ? 'all' : [project], chats: { dms: false, groups: false }, createdAt: 0, expiresAt: Number.MAX_SAFE_INTEGER, lastSeen: 0 };
  }

  private toolDeps(): ToolDeps {
    return {
      audit: this.deps.audit,
      ask: this.deps.ask,
      settled: (grant) => grant.level === 'full',
      now: this.deps.now ?? Date.now,
      always: this.always,
      cards: this.cards,
      live: (grantId) => {
        const plugin = pluginOf(grantId);
        return plugin !== undefined && this.deps.plugin(plugin) !== undefined;
      },
      ...(this.deps.starting ? { starting: this.deps.starting } : {}),
    };
  }

  private async listen(): Promise<number> {
    const listener = new ExternalListener({
      port: 0,
      authenticate: (token) => {
        const t = this.tokens.get(token);
        return t && this.grant(t.plugin, t.project);
      },
      serve: (grant) => mcpServerForGrant(grant, this.deps.tools, this.toolDeps()),
      ...(this.deps.log ? { log: this.deps.log } : {}),
    });
    const port = await listener.listen();
    this.listener = listener;
    return port;
  }
}

/** The session's line for its plugins (attached by external/launch.ts). */
const lines = new WeakMap<object, PluginLine>();
export const attachPluginLine = (session: object, line: PluginLine): void => void lines.set(session, line);
export const detachPluginLine = (session: object): void => void lines.delete(session);
export const pluginLineOf = (session: object): PluginLine | undefined => lines.get(session);
