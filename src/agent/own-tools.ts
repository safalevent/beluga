import type { AppToolResult } from '../shared/mcp-apps.js';

/**
 * Your own MCP servers' tools (your connectors and Claude in Chrome too), each with what a model
 * needs to call it, and calling one with no model turn. Your Claude Code is the one MCP client:
 * the sign-ins stay where it keeps them. For machines/factory-asks.ts, which decides every call.
 */
export interface OwnTool {
  /** Its whole name, as Claude Code spells it: `mcp__<server>__<tool>`. */
  readonly name: string;
  /** The server, as your settings name it. */
  readonly server: string;
  /** Its server as it is set up now (a hash): another one of the same name is another tool. */
  readonly setup: string;
  readonly description: string;
  /** The JSON Schema of its input. */
  readonly input: Readonly<Record<string, unknown>>;
  /** The server says it changes nothing: its word, never proof. */
  readonly readOnly: boolean;
}

export interface OwnToolList {
  readonly tools: readonly OwnTool[];
  /** Servers with no tools now, and how they are ("needs-auth", "failed"). */
  readonly without: ReadonlyArray<{ readonly server: string; readonly status: string }>;
}

export interface OwnTools {
  /** `projects`: folders whose own servers count too. `chrome`: with Claude in Chrome. `retry`: servers that were down are tried again. */
  list(projects: readonly string[], chrome: boolean, retry?: boolean): Promise<OwnToolList>;
  /** `signal`: never starts after it, and is no longer waited for. A call under way can't be taken back. */
  call(projects: readonly string[], chrome: boolean, tool: OwnTool, input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<AppToolResult>;
}
