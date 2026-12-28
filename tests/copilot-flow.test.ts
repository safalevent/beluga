import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { guardedBackend } from '../src/agent/runtime/guard.js';
import { copilotComplete } from '../src/agent/runtime/copilot/complete.js';
import { SECRET_READS, copilotArgs } from '../src/agent/runtime/copilot/connection.js';
import { COPILOT_CAPABILITIES } from '../src/agent/runtime/copilot/index.js';
import { createCopilotBackend } from '../src/agent/runtime/copilot/runner.js';
import { ScriptedCopilot } from '../src/agent/runtime/copilot/scripted.js';
import { belugaToolOf, copilotCalls, copilotInput, copilotTool } from '../src/agent/runtime/copilot/tools.js';
import type { AgentPlace, AgentRunInput } from '../src/agent/types.js';
import { agentForFriend } from '../src/core/gateway/serve.js';
import { fallbackFor } from '../src/shared/runtime-fallbacks.js';
import type { StepRecord } from '../src/shared/steps.js';
import { room } from './runtime-conformance.js';

/**
 * GitHub Copilot as an agent (BLG-873): its runs through `copilot --acp`, against a scripted Copilot
 * speaking the shapes Copilot CLI 1.0.107 sends. The scenarios every runtime shares are in
 * runtime-conformance.test.ts.
 */

const cwd = mkdtempSync(path.join(os.tmpdir(), 'beluga-copilot-'));

function input(prompt: string, extra: Partial<AgentRunInput> = {}): AgentRunInput & { events: Array<[string, string]>; steps: StepRecord[] } {
  const events: Array<[string, string]> = [];
  const steps: StepRecord[] = [];
  return { prompt, requesterName: 'kay', viaAgent: false, context: [], scope: 'folder', signal: new AbortController().signal, onEvent: (k, t) => void events.push([k, t]), onStep: (r) => void steps.push(r), onFileTouched: () => undefined, canUseTool: async () => true, events, steps, ...extra };
}

const place = (extra: Partial<AgentPlace> = {}): AgentPlace & { sessions: string[] } => {
  const sessions: string[] = [];
  return { cwd, additionalDirectories: [], autoEdit: true, onSession: (id) => void sessions.push(id), sessions, ...extra };
};

const backend = (cp: ScriptedCopilot) => createCopilotBackend({ cwd, autoEdit: true, additionalDirectories: [], bridge: room, connect: cp.connect });

/** A path under `/w` as this system resolves it (`D:\w\a.ts` on Windows). */
const inW = (p: string): string => path.resolve('/w', p);

describe('Copilot’s tools as Beluga’s', () => {
  it('knows each call by its kind, Copilot’s titles being words for people', () => {
    expect(copilotTool({ kind: 'read', title: 'Viewing /w/a.ts' })).toBe('read');
    expect(copilotTool({ kind: 'execute', title: 'List workspace contents' })).toBe('execute');
    expect(copilotTool({ kind: 'other', title: 'beluga_board-task_get' })).toBe('beluga_board-task_get');
    // A read-only MCP tool comes as a read: still known by its server and name.
    expect(copilotTool({ kind: 'read', title: 'beluga-list_peers' })).toBe('beluga-list_peers');
    expect(copilotTool({ kind: 'edit', title: 'apply_patch' })).toBe('edit');
  });

  it('names them the way Claude Code’s are, from the inputs Copilot sends', () => {
    expect(copilotCalls('read', { path: '/w/hello.txt' }, '/w')).toEqual([{ name: 'Read', input: { file_path: inW('hello.txt') } }]);
    expect(copilotCalls('execute', { command: 'ls -la', description: 'List workspace contents' }, '/w')).toEqual([{ name: 'Bash', input: { command: 'ls -la', description: 'List workspace contents' } }]);
    // Its apply_patch body comes as a bare string: one Write per file it adds.
    const patch = copilotInput({ rawInput: '*** Begin Patch\n*** Add File: /w/out.txt\n+hi\n*** Update File: /w/a.ts\n@@\n-a\n+b\n*** End Patch\n' as unknown as Record<string, unknown> });
    expect(copilotCalls('edit', patch, '/w').map((c) => [c.name, c.input.file_path])).toEqual([['Write', inW('out.txt')], ['Edit', inW('a.ts')]]);
    // Its permission request says the file and its diff instead.
    const created = { fileName: '/w/out.txt', diff: '\ndiff --git a/w/out.txt b/w/out.txt\ncreate file mode 100644\n--- a/dev/null\n+++ b/w/out.txt\n@@ -1,0 +1,1 @@\n+hi\n' };
    expect(copilotCalls('edit', created, '/w')).toEqual([{ name: 'Write', input: { file_path: inW('out.txt') } }]);
    expect(copilotCalls('edit', { path: '/w/a.ts', old_str: 'a', new_str: 'b' }, '/w')).toEqual([{ name: 'Edit', input: { file_path: inW('a.ts'), old_string: 'a', new_string: 'b' } }]);
    expect(copilotCalls('search', { pattern: 'TODO', path: '/w/src' }, '/w')[0]).toEqual({ name: 'Grep', input: { pattern: 'TODO', path: inW('src') } });
    expect(copilotCalls('fetch', { url: 'https://x.dev' }, '/w')[0]!.name).toBe('WebFetch');
    // Where a call is, from its locations when its input doesn't say.
    expect(copilotInput({ rawInput: {}, locations: [{ path: '/w/b.ts' }] })).toEqual({ path: '/w/b.ts' });
  });

  it('tells Beluga’s own MCP tools by `<server>-<tool>`, the longest suite first', () => {
    expect(belugaToolOf('beluga_board-task_get', ['beluga', 'beluga_board'])).toBe('mcp__beluga_board__task_get');
    expect(belugaToolOf('beluga-send_chat', ['beluga', 'beluga_board'])).toBe('mcp__beluga__send_chat');
    expect(belugaToolOf('github-mcp-server-get_issue', ['beluga'])).toBeUndefined();
    expect(copilotCalls('github-mcp-server-get_issue', { n: 1 }, '/w', ['beluga'])[0]!.name).toBe('mcp__copilot__github_mcp_server_get_issue');
  });
});

describe('Copilot’s command line for a run', () => {
  it('runs on Auto unless you picked a model or set one in Copilot (Free takes only Auto)', () => {
    expect(copilotArgs({}).slice(0, 2)).toEqual(['--model', 'auto']);
    expect(copilotArgs({ own: 'gpt-5.3-codex' })).not.toContain('--model');
    expect(copilotArgs({ model: 'claude-sonnet-4.5', effort: 'high' }).slice(0, 4)).toEqual(['--model', 'claude-sonnet-4.5', '--reasoning-effort', 'high']);
    // An effort goes with a model picked, never with Auto (each model takes its own levels).
    expect(copilotArgs({ model: 'auto', effort: 'high' })).not.toContain('--reasoning-effort');
  });

  it('turns secret reads down, since it reads in the folder without asking', () => {
    const args = copilotArgs({});
    for (const rule of ['read(.env)', 'read(.env.*)', 'read(*.pem)', 'read(~/.ssh/**)']) expect(args[args.indexOf(rule) - 1]).toBe('--deny-tool');
    expect(args.filter((a) => a === '--deny-tool')).toHaveLength(SECRET_READS.length);
  });
});

describe('a run on Copilot', () => {
  it('streams its steps, and asks you only about what Copilot asks about (a command that changes things)', async () => {
    const cp = new ScriptedCopilot();
    const canUseTool = vi.fn(async () => true);
    const quiet = input('hello', { canUseTool });
    await backend(cp).run(quiet);
    expect(quiet.steps.filter((s) => s.kind === 'tool').at(-1)).toMatchObject({ tool: 'Bash', status: 'done', input: { command: 'echo hello' } });
    expect(cp.answers).toEqual([]);
    const denied = input('ask first', { canUseTool: async () => false });
    expect(await backend(cp).run(denied)).toBe('denied: ask first');
    expect(cp.answers.at(-1)).toEqual({ outcome: { outcome: 'selected', optionId: 'reject_once' } });
    expect(denied.steps.filter((s) => s.kind === 'tool').at(-1)).toMatchObject({ tool: 'Bash', status: 'error' });
  });

  it('judges a new file on its path, and says it was touched', async () => {
    const cp = new ScriptedCopilot();
    const touched: string[] = [];
    const file = path.join(cwd, 'out.txt');
    const run = input(`edit ${file}`, { onFileTouched: (f) => void touched.push(f) });
    expect(await backend(cp).run(run)).toBe(`edited: ${file}`);
    expect(run.steps.filter((s) => s.kind === 'tool').at(-1)).toMatchObject({ tool: 'Write', status: 'done', input: { file_path: file } });
    expect(touched).toEqual([file]);
    // Outside the folder: Beluga's policy turns it down, and the step says why.
    const outside = input(`edit ${path.join(os.homedir(), '.zshrc')}`);
    expect(await backend(cp).run(outside)).toMatch(/^denied: edit/);
    expect(cp.answers.at(-1)).toEqual({ outcome: { outcome: 'selected', optionId: 'reject_once' } });
  });

  it('lets Beluga’s own tools through without asking you twice (their own gate asks)', async () => {
    const cp = new ScriptedCopilot();
    const canUseTool = vi.fn(async () => false);
    expect(await backend(cp).run(input('room', { canUseTool }))).toBe('room: kay');
    expect(canUseTool).not.toHaveBeenCalled();
  });

  it('plans in Copilot’s own Plan mode, then works in Agent mode once you approve', async () => {
    const cp = new ScriptedCopilot();
    const askUser = vi.fn(async () => ({ kind: 'plan' as const, approve: true, feedback: '' }));
    await backend(cp).run(input('hello', { plan: true, askUser }));
    expect(askUser).toHaveBeenCalledWith(expect.objectContaining({ kind: 'plan' }));
    const modes = cp.sent('session/set_config_option').filter((p) => p.configId === 'mode').map((p) => String(p.value).split('#')[1]);
    expect(modes).toEqual(['plan', 'agent']);
    expect(JSON.stringify(cp.sent('session/prompt').at(-1)?.prompt)).toContain('The plan is approved');
  });

  it('turns edits down while it plans', async () => {
    const cp = new ScriptedCopilot();
    const run = input(`edit ${path.join(cwd, 'plan-edit.txt')}`, { plan: true });
    expect(await backend(cp).run(run)).toMatch(/^denied: edit/);
    expect(run.steps.filter((s) => s.kind === 'tool').at(-1)?.output).toContain('Planning only looks');
  });

  it('continues a conversation with session/load, its replay kept out of the chat', async () => {
    const cp = new ScriptedCopilot();
    const first = place();
    await backend(cp).run(input('one', { place: first }));
    const again = place({ resume: first.sessions[0]! });
    const run = input('two', { place: again });
    expect(await backend(cp).run(run)).toBe('echo: two');
    expect(cp.sent('session/load').map((p) => p.sessionId)).toEqual([first.sessions[0]]);
    expect(again.sessions).toEqual([first.sessions[0]]);
    expect(run.events.filter(([k]) => k === 'text').map(([, t]) => t)).toEqual(['echo: two']);
    // A fork can't branch Copilot's session: it starts a new one.
    const fork = place({ resume: first.sessions[0]!, forkSession: true });
    await backend(cp).run(input('three', { place: fork }));
    expect(fork.sessions[0]).not.toBe(first.sessions[0]);
  });

  it('turns away friends’ tasks and guests, and hands a friend’s task to Claude, saying why', async () => {
    const cp = new ScriptedCopilot();
    const guarded = guardedBackend(backend(cp), COPILOT_CAPABILITIES);
    await expect(guarded.run(input('hello', { vetTool: () => undefined }))).rejects.toThrow(/friends/);
    await expect(guarded.run(input('hello', { guest: true }))).rejects.toThrow(/guests/);
    const copilot = { runtime: 'copilot', label: 'Copilot' };
    const claude = { runtime: 'claude', label: 'Claude' };
    expect(agentForFriend({ agent: copilot }, [copilot, claude], () => true)).toEqual({ agent: claude, note: fallbackFor('copilot', 'friends') });
  });
});

describe('around a run', () => {
  it('makes a side call without your instruction files, with only the tools it was given, and drops its session', async () => {
    const cp = new ScriptedCopilot();
    const drop = vi.fn(async () => true);
    const answer = await copilotComplete({ prompt: 'ask hello', system: 'Name this worktree.', cwd, model: 'haiku', tools: ['Read'], vetTool: () => ({ allow: true, reason: '' }) }, { connect: cp.connect, drop });
    // Its command wasn't one of the call's tools: turned down.
    expect(answer).toBe('denied: ask hello');
    expect(cp.starts.at(-1)!.args).toContain('--no-custom-instructions');
    expect(cp.starts.at(-1)!.args.slice(1, 3)).toEqual(['--model', 'auto']);
    expect(JSON.stringify(cp.sent('session/prompt').at(-1)?.prompt)).toContain('Name this worktree.');
    expect(drop).toHaveBeenCalledWith(cp.sent('session/prompt').at(-1)?.sessionId);
  });
});
