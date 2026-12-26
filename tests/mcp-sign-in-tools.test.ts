import { describe, expect, it } from 'vitest';
import { decideTool } from '../src/agent/policy.js';
import { runToolSuites } from '../src/agent/run-tools.js';
import type { AgentBackend, AgentRunInput, McpTools } from '../src/agent/types.js';
import { ViewShelf } from '../src/agent/view-tools.js';
import { type McpBackend, mcpSignInTools } from '../src/core/mcp-sign-in.js';
import { CLAUDE_AI_CONNECTORS_URL, type McpServerRow, type McpSignIn } from '../src/shared/mcp.js';
import { room } from './runtime-conformance.js';

/** The agent signs in to your MCP servers from the chat (mcp__beluga_mcp__*): never /mcp or a terminal. */

const PAGE = 'https://auth.example/authorize?client_id=x&state=y';
const ROWS: McpServerRow[] = [
  { name: 'figma', label: 'figma', from: 'user', status: 'needs-auth', canSignIn: true },
  { name: 'plugin:vercel:vercel', label: 'vercel', from: 'plugin', where: 'vercel', status: 'needs-auth', canSignIn: true },
  { name: 'claude.ai Gmail', label: 'Gmail', from: 'claude.ai', status: 'needs-auth', canSignIn: false },
  { name: 'linear', label: 'linear', from: 'user', status: 'connected', canSignIn: false },
  { name: 'granola', label: 'granola', from: 'user', status: 'connected', canSignIn: true },
  { name: 'broken', label: 'broken', from: 'user', status: 'failed', error: 'timed out', canSignIn: false },
];

/** A fake agent backend, like McpConnect: one sign-in per server at a time; `finish(name, ok)` ends the one the browser is on. */
function backend(start: (name: string) => McpSignIn = () => ({ url: PAGE })) {
  const started: Array<{ projects: readonly string[]; name: string }> = [];
  const waiting = new Map<string, (ok: boolean) => void>();
  const done = new Map<string, Promise<boolean>>();
  const agent: McpBackend = {
    mcpServers: async () => ROWS,
    mcpSignIn: async (projects, name) => {
      started.push({ projects, name });
      const res = start(name);
      if ('url' in res) done.set(name, new Promise<boolean>((resolve) => waiting.set(name, resolve)).finally(() => done.delete(name)));
      return res;
    },
    mcpSignedIn: (name) => done.get(name) ?? Promise.resolve(undefined),
    mcpSigningIn: (name) => done.has(name),
  };
  return { agent, started, finish: (name: string, ok = true) => waiting.get(name)?.(ok) };
}

function tools(agent: Parameters<typeof mcpSignInTools>[0], opened: string[], waitMs = 30) {
  return mcpSignInTools(agent, { roots: () => ['/p/a', '/p/b'], openPage: async (url) => void opened.push(url), waitMs });
}

describe('mcp_sign_in', () => {
  it('opens the sign-in page in your browser and answers once the server is connected', async () => {
    const { agent, started, finish } = backend();
    const opened: string[] = [];
    const answer = tools(agent, opened, 1_000).signIn('figma');
    await Promise.resolve();
    setTimeout(() => finish('figma'), 5);
    expect(await answer).toEqual({ ok: true, text: expect.stringContaining('Signed in to figma') });
    expect(opened).toEqual([PAGE]);
    expect(started).toEqual([{ projects: ['/p/a', '/p/b'], name: 'figma' }]);
  });

  it('starts a sign-in for a server that is connected without tools', async () => {
    const { agent, started, finish } = backend();
    const answer = tools(agent, [], 1_000).signIn('granola');
    setTimeout(() => finish('granola'), 5);
    expect((await answer).ok).toBe(true);
    expect(started.map((s) => s.name)).toEqual(['granola']);
  });

  it('still waiting: says the page is open, and a second call waits again without a new page', async () => {
    const { agent, started, finish } = backend();
    const opened: string[] = [];
    const t = tools(agent, opened);
    const first = await t.signIn('figma');
    expect(first.ok).toBe(true);
    expect(first.text).toMatch(/page is open in the browser/);
    expect(first.text).toMatch(/call mcp_sign_in again/);
    const second = t.signIn('figma');
    setTimeout(() => finish('figma'), 5);
    expect((await second).text).toContain('Signed in to figma');
    expect(started).toHaveLength(1);
    expect(opened).toEqual([PAGE]);
  });

  it('waits on a sign-in started from the MCP chip or Settings instead of starting over', async () => {
    const { agent, started, finish } = backend();
    await agent.mcpSignIn!(['/p/a'], 'figma');
    const opened: string[] = [];
    const answer = tools(agent, opened, 1_000).signIn('figma');
    setTimeout(() => finish('figma'), 5);
    expect((await answer).text).toContain('Signed in to figma');
    expect(started).toHaveLength(1);
    expect(opened).toEqual([]);
  });

  it('a claude.ai connector: opens claude.ai’s connectors page instead', async () => {
    const { agent, started } = backend();
    const opened: string[] = [];
    const answer = await tools(agent, opened).signIn('Gmail');
    expect(opened).toEqual([CLAUDE_AI_CONNECTORS_URL]);
    expect(started).toEqual([]);
    expect(answer.text).toMatch(/claude\.ai/);
  });

  it('already connected, unknown or not signed in from here: says so and opens nothing', async () => {
    const { agent, started } = backend();
    const opened: string[] = [];
    const t = tools(agent, opened);
    expect((await t.signIn('linear')).text).toMatch(/already connected/);
    const unknown = await t.signIn('nope');
    expect(unknown.ok).toBe(false);
    expect(unknown.text).toMatch(/No MCP server named nope.*figma/);
    expect((await t.signIn('broken')).ok).toBe(false);
    expect(opened).toEqual([]);
    expect(started).toEqual([]);
  });
});

describe('the beluga_mcp suite', () => {
  const fake: McpTools = { servers: async () => 'list', signIn: async (name) => ({ ok: name === 'figma', text: `tried ${name}` }) };
  const base = { prompt: 'hi', requesterName: 'me', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal, onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true } as unknown as AgentRunInput;

  it('is mounted only for a run given the tools', () => {
    expect(runToolSuites(base, room, new ViewShelf(), '/tmp').beluga_mcp).toBeUndefined();
    expect(runToolSuites({ ...base, mcpTools: fake }, room, new ViewShelf(), '/tmp').beluga_mcp?.tools.map((t) => t.name)).toEqual(['mcp_servers', 'mcp_sign_in']);
  });

  it('never asks you: only your own runs have it, and you finish the sign-in yourself', () => {
    const ctx = { cwd: '/tmp', roots: ['/tmp'], autoEdit: false, scope: 'full' } as never;
    expect(decideTool('mcp__beluga_mcp__mcp_servers', {}, ctx)).toBe('allow');
    expect(decideTool('mcp__beluga_mcp__mcp_sign_in', { name: 'figma' }, ctx)).toBe('allow');
  });
});
