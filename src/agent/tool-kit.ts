import { AsyncLocalStorage } from 'node:async_hooks';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';

/**
 * Beluga's tools as plain definitions, apart from how they reach an agent (BLG-442): one registry,
 * two mounts. Claude mounts a suite in-process (agent/runtime/claude/sdk-mount.ts); any other
 * runtime mounts it over stdio (agent/tool-host.ts, `beluga mcp-serve`). Same tools, same schemas.
 */

export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: S;
  readonly annotations?: ToolAnnotations;
  readonly handler: (args: z.infer<z.ZodObject<S>>, extra: unknown) => Promise<CallToolResult>;
}

/** One tool (the same shape as the Agent SDK's `tool()`, so a definition reads the same). */
export function tool<S extends z.ZodRawShape>(name: string, description: string, inputSchema: S, handler: ToolDef<S>['handler'], extras?: { readonly annotations?: ToolAnnotations }): ToolDef<S> {
  return { name, description, inputSchema, handler, ...(extras?.annotations ? { annotations: extras.annotations } : {}) };
}

/** A named set of tools: one MCP server (`beluga`, `beluga_board`…), its tools `mcp__<name>__<tool>`. */
export interface ToolSuite {
  readonly name: string;
  readonly version: string;
  /** Its tools are in the prompt from the start, never deferred behind a tool search (a call with no built-in tools). */
  readonly alwaysLoad?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a suite mixes tools of every input shape
  readonly tools: ReadonlyArray<ToolDef<any>>;
}

export function toolSuite(suite: ToolSuite): ToolSuite {
  return suite;
}

/**
 * A run's suite as it is mounted: each call is worked on as part of that run, whoever's connection or
 * process brings it in. What a tool asks of the context (who asks, core/client-context.ts; the run,
 * core/acting-run.ts) is then this run's, never the one's that opened the connection.
 */
export function inThisRun(suite: ToolSuite): ToolSuite {
  const within = AsyncLocalStorage.snapshot();
  return { ...suite, tools: suite.tools.map((t) => ({ ...t, handler: (args, extra) => within(() => t.handler(args, extra)) })) };
}

/**
 * An argument agents also send under another name (Ratel B3: send_chat {message}, task_note {note}):
 * the schema takes both as optional (no preprocess: a tool whose input can't be JSON Schema is
 * dropped), and the handler takes the first one given, or says which one it needs.
 */
export function either<T>(name: string, ...given: ReadonlyArray<T | undefined>): T {
  const value = given.find((v) => v !== undefined);
  if (value === undefined) throw new Error(`${name} is required`);
  return value;
}

/** A tool's full name as the agent calls it, policy sees it, and vetTool judges it. */
export const toolName = (suite: string, tool: string): string => `mcp__${suite}__${tool}`;
