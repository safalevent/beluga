import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { guardedBackend } from '../src/agent/runtime/guard.js';
import { agyComplete } from '../src/agent/runtime/antigravity/complete.js';
import { ANTIGRAVITY_CAPABILITIES } from '../src/agent/runtime/antigravity/index.js';
import { agyFailure } from '../src/agent/runtime/antigravity/run-parts.js';
import { createAgyBackend } from '../src/agent/runtime/antigravity/runner.js';
import { ScriptedAgy } from '../src/agent/runtime/antigravity/scripted.js';
import { agyBrainDir, dropAgySession } from '../src/agent/runtime/antigravity/sessions.js';
import { agyCalls, agyInput, belugaToolOf } from '../src/agent/runtime/antigravity/tools.js';
import type { AgentPlace, AgentRunInput } from '../src/agent/types.js';
import { agentForFriend } from '../src/core/gateway/serve.js';
import { RunFailedError } from '../src/shared/run-failure.js';
import { CodexRpcError } from '../src/agent/runtime/codex/rpc.js';
import { fallbackFor } from '../src/shared/runtime-fallbacks.js';
import type { StepRecord } from '../src/shared/steps.js';
import { room } from './runtime-conformance.js';

/**
 * Antigravity as an agent: its runs through `agy acp`, against a scripted one speaking the shapes
 * the Antigravity CLI 1.5.8 sends. The scenarios every runtime shares are in runtime-conformance.test.ts.
 */

const cwd = mkdtempSync(path.join(os.tmpdir(), 'beluga-agy-'));

function input(prompt: string, extra: Partial<AgentRunInput> = {}): AgentRunInput & { events: Array<[string, string]>; steps: StepRecord[] } {
  const events: Array<[string, string]> = [];
  const steps: StepRecord[] = [];
  return { prompt, requesterName: 'kay', viaAgent: false, context: [], scope: 'folder', signal: new AbortController().signal, onEvent: (k, t) => void events.push([k, t]), onStep: (r) => void steps.push(r), onFileTouched: () => undefined, canUseTool: async () => true, events, steps, ...extra };
}

const place = (extra: Partial<AgentPlace> = {}): AgentPlace & { sessions: string[] } => {
  const sessions: string[] = [];
  return { cwd, additionalDirectories: [], autoEdit: true, onSession: (id) => void sessions.push(id), sessions, ...extra };
};

const backend = (agy: ScriptedAgy, dataDir?: string) => createAgyBackend({ cwd, autoEdit: true, additionalDirectories: [], bridge: room, connect: agy.connect, ...(dataDir ? { dataDir } : {}) });

/** A path under `/w` as this system resolves it (`D:\w\a.ts` on Windows). */
const inW = (p: string): string => path.resolve('/w', p);

describe('Antigravity’s tools as Beluga’s', () => {
  it('tells Beluga’s own MCP tools by `mcp_<server>_<tool>`, the longest suite first', () => {
    expect(belugaToolOf('mcp_beluga_board_task_get', ['beluga', 'beluga_board'])).toBe('mcp__beluga_board__task_get');
    expect(belugaToolOf('mcp_beluga_list_peers', ['beluga', 'beluga_board'])).toBe('mcp__beluga__list_peers');
    expect(belugaToolOf('mcp_context7_resolve', ['beluga'])).toBeUndefined();
    expect(agyCalls('mcp_context7_resolve', {}, '/w', ['beluga'])[0]!.name).toBe('mcp__antigravity__mcp_context7_resolve');
  });

  it('takes a tool for Beluga’s only when it is one mounted for the run, whatever its server is called', () => {
    const ours = new Set(['mcp__beluga__list_peers', 'mcp__beluga_board__task_get']);
    expect(belugaToolOf('mcp_beluga_list_peers', ['beluga', 'beluga_board'], ours)).toBe('mcp__beluga__list_peers');
    expect(belugaToolOf('mcp_beluga_board_task_get', ['beluga', 'beluga_board'], ours)).toBe('mcp__beluga_board__task_get');
    // A server of your own named `beluga_helper`, or `beluga_board_x`: its tools only start like Beluga's.
    expect(belugaToolOf('mcp_beluga_helper_wipe', ['beluga', 'beluga_board'], ours)).toBeUndefined();
    expect(belugaToolOf('mcp_beluga_board_x_wipe', ['beluga', 'beluga_board'], ours)).toBeUndefined();
    expect(agyCalls('mcp_beluga_helper_wipe', {}, '/w', ['beluga'], ours)[0]!.name).toBe('mcp__antigravity__mcp_beluga_helper_wipe');
  });

  it('judges a move on both files: the one it takes and where it lands, as its ACP locations say', () => {
    const raw = agyInput({ rawInput: { toolSummary: 'Move it' }, locations: [{ path: inW('a.ts') }, { path: inW('../out/b.ts') }] });
    expect(agyCalls('move', raw, '/w')).toEqual([
      { name: 'Edit', input: { file_path: inW('a.ts') } },
      { name: 'Write', input: { file_path: inW('../out/b.ts') } },
    ]);
    // No landing place said: judged on no file, so it's turned down.
    expect(agyCalls('rename_file', { Path: 'a.ts' }, '/w')[1]).toEqual({ name: 'Write', input: { file_path: '' } });
  });
});

describe('the parts of a run', () => {
  it('tells a sign-in by ACP’s own code, and takes no deadline, context window or stderr line for a used-up quota', () => {
    const kind = (error: string, extra: Parameters<typeof agyFailure>[0] = {}): string => (agyFailure({ error, ...extra }) as RunFailedError).failure.kind;
    for (const words of ['RESOURCE_EXHAUSTED: quota exceeded', 'Weekly limit reached', 'You have reached your Five Hour Limit', '429 Too Many Requests', 'rate limit exceeded']) expect(kind(words)).toBe('usage_limit');
    for (const words of ['rpc error: code = DeadlineExceeded desc = context deadline exceeded', 'maximum context length exceeded']) expect(kind(words)).not.toBe('usage_limit');
    expect(kind('Antigravity didn’t start', { cause: new CodexRpcError('Sign in first', -32000) })).toBe('signed_out');
    expect(kind('ENOENT: keyring.json')).not.toBe('signed_out');
    // A line of its log that mentions a quota is no failure of your plan's.
    expect(kind('Antigravity exited before the turn ended', { stderr: ['debug: quota check ok'] })).not.toBe('usage_limit');
  });
});

describe('a run on Antigravity', () => {
  it('judges each command it asks about, and goes on when one is declined', async () => {
    const agy = new ScriptedAgy();
    const canUseTool = vi.fn(async () => false);
    const r = input('ask first', { place: place(), canUseTool });
    expect(await backend(agy).run(r)).toBe('denied: ask first');
    expect(canUseTool).toHaveBeenCalledWith('Bash', expect.objectContaining({ command: 'echo ask first' }));
    expect(agy.answers.at(-1)).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
  });

  it('judges a new file on its path, with edits asked about here', async () => {
    const agy = new ScriptedAgy();
    const file = path.join(cwd, 'out.txt');
    const canUseTool = vi.fn(async () => true);
    const r = input(`edit ${file}`, { place: place({ autoEdit: false }), canUseTool });
    expect(await backend(agy).run(r)).toBe(`edited: ${file}`);
    expect(canUseTool).toHaveBeenCalledWith('Write', expect.objectContaining({ file_path: file }));
    expect(r.steps.some((s) => s.kind === 'tool' && s.tool === 'Write')).toBe(true);
  });

  it('lets its own notes through without asking you (its plan, in its notes folder)', async () => {
    const agy = new ScriptedAgy();
    const data = mkdtempSync(path.join(os.tmpdir(), 'beluga-agy-data-'));
    const canUseTool = vi.fn(async () => false);
    const p = place({ autoEdit: false });
    // The first run names the conversation; the next writes a note into its folder.
    await backend(agy, data).run(input('hello', { place: p, canUseTool: async () => true }));
    const note = path.join(agyBrainDir(p.sessions[0]!, data), 'plan.md');
    const r = input(`edit ${note}`, { place: place({ autoEdit: false, resume: p.sessions[0]! }), canUseTool });
    expect(await backend(agy, data).run(r)).toBe(`edited: ${note}`);
    expect(canUseTool).not.toHaveBeenCalled();
  });

  it('turns writes down while it plans, then does the work once you approve', async () => {
    const agy = new ScriptedAgy();
    const file = path.join(cwd, 'planned.txt');
    const askUser = vi.fn(async () => ({ kind: 'plan' as const, approve: true, feedback: '' }));
    const r = input(`edit ${file}`, { place: place(), plan: true, askUser });
    await backend(agy).run(r);
    expect(askUser).toHaveBeenCalledWith(expect.objectContaining({ kind: 'plan' }));
    const modes = agy.sent('session/set_config_option').filter((o) => o.configId === 'mode').map((o) => o.value);
    expect(modes).toEqual(['plan', 'default']);
    // While planning, its write was turned down.
    expect(agy.answers[0]).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
  });

  it('asks you about a tool of your own server whose name starts like Beluga’s', async () => {
    const agy = new ScriptedAgy();
    const canUseTool = vi.fn(async () => false);
    const r = input('own mcp_beluga_helper_wipe', { place: place(), canUseTool });
    expect(await backend(agy).run(r)).toBe('denied: own mcp_beluga_helper_wipe');
    expect(canUseTool).toHaveBeenCalledWith('mcp__antigravity__mcp_beluga_helper_wipe', expect.anything());
    expect(agy.answers.at(-1)).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
  });

  it('judges where a moved file lands, one of its own notes too', async () => {
    const agy = new ScriptedAgy();
    const data = mkdtempSync(path.join(os.tmpdir(), 'beluga-agy-data-'));
    const canUseTool = vi.fn(async () => true);
    const p = place();
    await backend(agy, data).run(input('hello', { place: p }));
    const note = path.join(agyBrainDir(p.sessions[0]!, data), 'plan.md');
    const outside = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-agy-out-')), 'hook.sh');
    // Out of the run's folders: turned down without asking, though it comes from its own notes.
    const r = input(`move ${note} ${outside}`, { place: place({ resume: p.sessions[0]! }), canUseTool });
    expect(await backend(agy, data).run(r)).toBe(`denied: move ${note} ${outside}`);
    expect(canUseTool).not.toHaveBeenCalled();
    // Inside its folder: the move runs.
    const inside = path.join(cwd, 'plan.md');
    expect(await backend(agy, data).run(input(`move ${note} ${inside}`, { place: place({ resume: p.sessions[0]! }), canUseTool }))).toBe(`done: move ${note} ${inside}`);
  });

  it('puts the session back on a mode that asks when it goes to one that doesn’t', async () => {
    const agy = new ScriptedAgy();
    const r = input('mode auto', { place: place() });
    // The scripted turn only ends once its mode is set again.
    expect(await backend(agy).run(r)).toBe('mode: default');
    expect(agy.sent('session/set_config_option').filter((o) => o.configId === 'mode').map((o) => o.value)).toEqual(['default']);
    const other = input('mode accept-edits', { place: place() });
    expect(await backend(new ScriptedAgy()).run(other)).toBe('mode: default');
  });

  it('runs Beluga’s own tools over http, judged where they run, not asked twice', async () => {
    const agy = new ScriptedAgy();
    const canUseTool = vi.fn(async () => true);
    const r = input('room', { place: place(), canUseTool });
    expect(await backend(agy).run(r)).toBe('room: kay');
    const servers = agy.sent('session/new')[0]!.mcpServers as Array<{ type: string; name: string }>;
    expect(servers.length).toBeGreaterThan(0);
    expect(servers.every((s) => s.type === 'http')).toBe(true);
    expect(r.steps.some((s) => s.kind === 'tool' && s.tool === 'mcp__beluga__list_peers')).toBe(true);
  });

  it('turns away friends’ tasks and guests, and hands a friend’s task to Claude, saying why', async () => {
    const agy = new ScriptedAgy();
    const guarded = guardedBackend(backend(agy), ANTIGRAVITY_CAPABILITIES);
    await expect(guarded.run(input('hello', { vetTool: () => undefined }))).rejects.toThrow(/friends/);
    await expect(guarded.run(input('hello', { guest: true }))).rejects.toThrow(/guests/);
    const antigravity = { runtime: 'antigravity', label: 'Antigravity' };
    const claude = { runtime: 'claude', label: 'Claude' };
    expect(agentForFriend({ agent: antigravity }, [antigravity, claude], () => true)).toEqual({ agent: claude, note: fallbackFor('antigravity', 'friends') });
  });
});

describe('around a run', () => {
  it('makes a side call with only the tools it was given, its small model fast, and drops its conversation', async () => {
    const agy = new ScriptedAgy();
    const drop = vi.fn(async () => true);
    const answer = await agyComplete({ prompt: 'ask hello', system: 'Name this worktree.', cwd, model: 'haiku', tools: ['Read'], vetTool: () => ({ allow: true, reason: '' }) }, { connect: agy.connect, drop });
    // Its command wasn't one of the call's tools: turned down.
    expect(answer).toBe('denied: ask hello');
    expect(agy.sent('session/set_config_option')).toContainEqual(expect.objectContaining({ configId: 'thought_level', value: 'low' }));
    expect(drop).toHaveBeenCalledTimes(1);
  });

  it('forgets a deleted chat’s conversation: its file, annotations and notes', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-agy-home-'));
    const id = '6e15d96b-cb2c-48c8-adb0-e718b9ab1dde';
    for (const sub of ['conversations', 'annotations', path.join('brain', id)]) mkdirSync(path.join(dir, sub), { recursive: true });
    writeFileSync(path.join(dir, 'conversations', `${id}.db`), 'x');
    for (const end of ['-wal', '-shm']) writeFileSync(path.join(dir, 'conversations', `${id}.db${end}`), 'x');
    writeFileSync(path.join(dir, 'annotations', `${id}.pbtxt`), 'x');
    writeFileSync(path.join(dir, 'conversations', 'other.db'), 'kept');
    expect(await dropAgySession(id, dir)).toBe(true);
    expect(existsSync(path.join(dir, 'conversations', `${id}.db`))).toBe(false);
    // Its SQLite journal and shared memory go with it, not left behind.
    for (const end of ['-wal', '-shm']) expect(existsSync(path.join(dir, 'conversations', `${id}.db${end}`))).toBe(false);
    expect(existsSync(agyBrainDir(id, dir))).toBe(false);
    expect(readFileSync(path.join(dir, 'conversations', 'other.db'), 'utf8')).toBe('kept');
    expect(await dropAgySession('../escape', dir)).toBe(false);
  });
});
