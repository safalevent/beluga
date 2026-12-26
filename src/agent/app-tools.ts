import { z } from 'zod';
import { tool, toolSuite } from './tool-kit.js';

/**
 * Beluga itself as an agent's tools (server `beluga_app`): find what can be looked at or changed in
 * the app, then call it by name. There are hundreds, so they are searched, not listed. Each has its
 * own rule: many just run, a risky one shows you a card (src/external/domain/inside.ts).
 */
export interface AppTools {
  /** `looks`: only what reads is there. */
  readonly looks: boolean;
  find(query: string, limit?: number): Promise<string>;
  call(name: string, args: Record<string, unknown>): Promise<{ readonly text: string; readonly failed: boolean; readonly image?: { readonly data: string; readonly mimeType: string } }>;
}

export function createAppTools(app: AppTools) {
  return toolSuite({
    name: 'beluga_app',
    version: '0.1.0',
    tools: [
      tool(
        'beluga_find',
        `Find what you can ${app.looks ? 'look at' : 'look at or change'} in the Beluga app itself: its settings and look, projects, worktrees, git, pull requests, CI, files, terminals, usage and more. Returns matching tools with the input each takes; use one with beluga_call.`,
        { query: z.string().min(1).max(200).describe('Plain words: “dark theme”, “list worktrees”, “usage this week”'), limit: z.number().int().min(1).max(20).optional() },
        async ({ query, limit }) => ({ content: [{ type: 'text' as const, text: await app.find(query, limit) }] }),
      ),
      tool(
        'beluga_call',
        'Use a tool that beluga_find found, by its name. A risky one asks the user first; when they say no, that is their answer.',
        { tool: z.string().min(1).max(100), arguments: z.record(z.string(), z.unknown()).optional() },
        async ({ tool: name, arguments: args }) => {
          const got = await app.call(name, args ?? {});
          return { content: got.image ? [{ type: 'image' as const, ...got.image }] : [{ type: 'text' as const, text: got.text }], ...(got.failed ? { isError: true } : {}) };
        },
      ),
    ],
  });
}
