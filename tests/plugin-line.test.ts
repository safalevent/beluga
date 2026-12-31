import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import type { AskAnswer, ExternalToolDef } from '../src/external/adapters/mcp-tools.js';
import type { Grant } from '../src/external/domain/grant.js';
import { reachesProject } from '../src/external/domain/grant.js';
import { PluginLine, type PluginOnLine } from '../src/external/plugin-line.js';
import { externalRequester } from '../src/core/trust.js';

/** A plugin's own line to Beluga's tools (docs/plugins.md): for its project, at what you agreed to, for as long as it is on. */

const tool = (name: ExternalToolDef['name'], run: (grant: Grant) => unknown): ExternalToolDef => ({
  name,
  description: name,
  inputSchema: { project: z.string().optional() },
  resolve: (args, grant) => ({ target: '', inScope: args.project === undefined || reachesProject(grant, args.project as string), project: { id: 'p1', name: 'one' } }),
  run: (_args, grant) => run(grant),
});

let line: PluginLine;
afterEach(() => line.stop());

const post = async (at: { url: string; token: string }, name: string, args: object = {}): Promise<{ status: number; error?: string }> => {
  const res = await fetch(at.url, { method: 'POST', headers: { authorization: `Bearer ${at.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  if (res.status !== 200) return { status: res.status };
  const { result } = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  return { status: 200, ...(result.isError ? { error: (JSON.parse(result.content[0]!.text) as { error: string }).error } : {}) };
};

it('reaches its own project at the level you agreed to, asks for what asks each time, and ends with the plugin', async () => {
  const on = new Map<string, PluginOnLine>([['board', { name: 'Board', level: 'full' }], ['notes', { name: 'Notes', level: 'trusted' }]]);
  const asked: string[] = [];
  const answer: AskAnswer = 'no';
  const stopped: string[] = [];
  line = new PluginLine({
    plugin: (id) => on.get(id),
    // One that only reads, one that ends a worktree (an Always settles it), one that asks every time.
    tools: [tool('beluga_project_list', () => 'ok'), tool('merge_worktree', () => 'ok'), tool('computer_forget', () => 'ok')],
    audit: { append: () => undefined, recent: () => [] } as never,
    ask: async (title) => (asked.push(title), answer),
    stopWork: (id) => (stopped.push(id), true),
  });

  const board = (await line.open('board', 'p1'))!;
  expect(await post(board, 'beluga_project_list', { project: 'p1' })).toEqual({ status: 200 });
  expect(await post(board, 'beluga_project_list', { project: 'p2' })).toEqual({ status: 200, error: 'project_denied' });
  // Turning it on was the yes to this…
  expect(await post(board, 'merge_worktree')).toEqual({ status: 200 });
  expect(asked).toEqual([]);
  // …never to what is asked each time, nor for a plugin that only starts chats.
  expect(await post(board, 'computer_forget')).toEqual({ status: 200, error: 'declined' });
  expect(await post((await line.open('notes', 'p1'))!, 'merge_worktree')).toEqual({ status: 200, error: 'declined' });
  expect(asked).toHaveLength(2);

  expect(line.lookup(externalRequester('plugin:board'))).toEqual({ name: 'Board', level: 'full' });
  expect(line.lookup(externalRequester('board'))).toBeUndefined();
  expect(await line.open('nobody')).toBeUndefined();

  // Reloaded: the old program's token is no good, and what it started goes on. Turned off: that stops too.
  line.closeTokens('board');
  expect((await post(board, 'beluga_project_list')).status).toBe(401);
  expect(stopped).toEqual([]);
  const again = (await line.open('board', 'p1'))!;
  on.delete('board');
  line.drop('board');
  expect((await post(again, 'beluga_project_list')).status).toBe(401);
  expect(line.lookup(externalRequester('plugin:board'))).toBeUndefined();
  expect(stopped).toEqual(['plugin:board']);
});
