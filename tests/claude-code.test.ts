import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentStatus } from '../src/core/claude-code/agents.js';
import { sessionLive, type CcSession } from '../src/core/claude-code/model.js';
import { Tail } from '../src/core/claude-code/tail.js';
import { factsOf, parseLine, parseNotices } from '../src/core/claude-code/transcript.js';
import { ClaudeCodeWatcher } from '../src/core/claude-code/watch.js';
import { parseArgs } from '../src/ipc/api.js';
import { Store, initialState } from '../src/core/store.js';
import type { Project } from '../src/workspaces/types.js';

/** Fake Claude Code transcripts: the same line shapes Claude Code writes. */
const T0 = Date.parse('2026-10-18T20:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const SID = 'c40fea54-5cab-4cc2-9384-84792e63291d';
const CWD = '/work/klaude/madrid';

const user = (text: string, at: number, extra: Record<string, unknown> = {}): string => JSON.stringify({ type: 'user', timestamp: iso(at), sessionId: SID, cwd: CWD, message: { role: 'user', content: text }, ...extra });
const assistant = (content: unknown[], at: number, extra: Record<string, unknown> = {}, stop: string | null = 'tool_use'): string =>
  JSON.stringify({ type: 'assistant', timestamp: iso(at), sessionId: SID, cwd: CWD, message: { role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, usage: { input_tokens: 2, cache_read_input_tokens: 1000, cache_creation_input_tokens: 10, output_tokens: 50 } }, ...extra });
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input });
const toolResult = (id: string, at: number, opts: { error?: boolean; tur?: unknown; text?: string } = {}): string =>
  JSON.stringify({ type: 'user', timestamp: iso(at), sessionId: SID, cwd: CWD, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: opts.text ?? 'ok' }], is_error: opts.error ?? false }] }, ...(opts.tur ? { toolUseResult: opts.tur } : {}) });
const notice = (taskId: string, toolUseId: string, status: string, summary: string): string =>
  `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;

describe('transcript lines → steps', () => {
  it('skips blank, broken, request-log and non-object lines', () => {
    expect(parseLine('')).toBeUndefined();
    expect(parseLine('{not json')).toBeUndefined();
    expect(parseLine('[1,2]')).toBeUndefined();
    expect(parseLine('{"type":"api-request-blob","message":{}}')).toBeUndefined();
    expect(parseLine('{"type":"api-request","id":1}')).toBeUndefined();
    expect(parseLine('{"type":"user"}')).toEqual({ type: 'user' });
  });

  it('reads your messages without the wrappers tools add, and skips what Claude Code adds itself', () => {
    const f = factsOf(parseLine(user('<system_instruction>attached files</system_instruction>\n\nFix the login page', T0))!);
    expect(f.steps).toEqual([{ ts: T0, kind: 'user', text: 'Fix the login page' }]);
    expect(f.title).toBe('Fix the login page');
    expect(f.final).toBe(false);
    expect(factsOf(parseLine(user('<system-reminder>x</system-reminder>', T0))!).steps).toEqual([]);
    expect(factsOf(parseLine(user('[Image: original 10x10]', T0, { isMeta: true }))!).steps).toEqual([]);
    expect(factsOf(parseLine(user('[Request interrupted by user]', T0))!).steps[0]).toMatchObject({ kind: 'note', text: 'Interrupted' });
  });

  it("reads Claude's words, tool calls, context size and whether it ended its turn", () => {
    const f = factsOf(parseLine(assistant([{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Looking.' }, toolUse('t1', 'Read', { file_path: `${CWD}/a.ts` })], T0))!);
    expect(f.steps.map((s) => [s.kind, s.text, s.status])).toEqual([
      // Thinking is a step of its own (opened from the transcript); its time is set once it's placed.
      ['thinking', 'Thought', undefined],
      ['text', 'Looking.', undefined],
      ['tool', 'Reading a.ts', 'running'],
    ]);
    expect(f.tokens).toBe(1062);
    expect(f.model).toBe('claude-opus-5-5');
    expect(f.final).toBe(false);
    const end = factsOf(parseLine(assistant([{ type: 'text', text: 'Done.' }], T0, {}, 'end_turn'))!);
    expect(end.final).toBe(true);
    const synthetic = factsOf(parseLine(JSON.stringify({ type: 'assistant', timestamp: iso(T0), message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error' }] } }))!);
    expect(synthetic.steps[0]).toMatchObject({ kind: 'note', text: 'API Error' });
    expect(synthetic.model).toBeUndefined();
  });

  it('sees sub-agents launched, sent to the background, and reporting back', () => {
    const launch = factsOf(parseLine(assistant([toolUse('toolu_A', 'Agent', { description: 'Fix worktrees', subagent_type: 'general-purpose', prompt: 'long' })], T0))!);
    expect(launch.launches).toEqual([{ toolUseId: 'toolu_A', description: 'Fix worktrees', type: 'general-purpose', background: false, ts: T0 }]);
    const async = factsOf(parseLine(toolResult('toolu_A', T0 + 1, { text: 'Async agent launched successfully.\nagentId: a1', tur: { isAsync: true, status: 'async_launched', agentId: 'a1' } }))!);
    expect(async.results).toEqual([{ toolUseId: 'toolu_A', error: false, async: true, agentId: 'a1', ts: T0 + 1, output: 'Async agent launched successfully.\nagentId: a1' }]);
    const queued = factsOf(parseLine(JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(T0 + 5), content: notice('a1', 'toolu_A', 'completed', 'Agent "Fix worktrees" finished') }))!);
    expect(queued.notices).toEqual([{ taskId: 'a1', toolUseId: 'toolu_A', status: 'completed', summary: 'Agent "Fix worktrees" finished', ts: T0 + 5 }]);
    expect(queued.steps).toEqual([]);
    const dequeued = factsOf(parseLine(JSON.stringify({ type: 'queue-operation', operation: 'remove', timestamp: iso(T0 + 6), content: notice('a1', 'toolu_A', 'completed', 'x') }))!);
    expect(dequeued.notices).toEqual([]);
    const attached = factsOf(parseLine(JSON.stringify({ type: 'attachment', timestamp: iso(T0 + 5), attachment: { type: 'queued_command', prompt: notice('a1', 'toolu_A', 'completed', 'Agent finished') } }))!);
    expect(attached.steps).toEqual([{ ts: T0 + 5, kind: 'note', text: 'Agent finished' }]);
    const inMessage = factsOf(parseLine(user(notice('b2', 'toolu_B', 'failed', 'Command failed'), T0 + 7))!);
    expect(inMessage.notices[0]).toMatchObject({ taskId: 'b2', status: 'failed' });
    expect(parseNotices('<task-notification><task-id>x</task-id></task-notification>', 0)).toEqual([]);
  });
});

describe('agent status', () => {
  const base = { now: T0 + 60_000, idleMs: 5 * 60_000 };
  it('trusts the session when its word is newer than the agent, else the agent itself', () => {
    expect(agentStatus({ ...base, lastAt: T0, final: false })).toEqual({ status: 'running' });
    expect(agentStatus({ ...base, lastAt: T0, final: true })).toEqual({ status: 'finished', endedAt: T0 });
    expect(agentStatus({ ...base, lastAt: T0, final: false, notice: { taskId: 'a', status: 'killed', ts: T0 + 10 } })).toEqual({ status: 'stopped', endedAt: T0 + 10 });
    // Resumed after it reported: working again.
    expect(agentStatus({ ...base, lastAt: T0 + 50_000, final: false, notice: { taskId: 'a', status: 'completed', ts: T0 } })).toEqual({ status: 'running' });
    expect(agentStatus({ ...base, lastAt: T0, final: false, result: { toolUseId: 't', error: true, async: false, ts: T0 + 1 } })).toEqual({ status: 'failed', endedAt: T0 + 1 });
    expect(agentStatus({ ...base, lastAt: T0, final: false, result: { toolUseId: 't', error: false, async: true, ts: T0 + 1 } })).toEqual({ status: 'running' });
    expect(agentStatus({ ...base, now: T0 + 10 * 60_000, lastAt: T0, final: false })).toEqual({ status: 'idle' });
    // Quiet, and Claude Code marked it finished: finished, not idle.
    expect(agentStatus({ ...base, now: T0 + 10 * 60_000, lastAt: T0, final: false, marked: true })).toEqual({ status: 'finished', endedAt: T0 });
    expect(agentStatus({ ...base, lastAt: T0, final: false, marked: true })).toEqual({ status: 'running' });
  });
});

describe('files: tail, head, meta', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-cc-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads only what was added, whole lines only', () => {
    const file = path.join(dir, 'a.jsonl');
    expect(new Tail(file).read()).toEqual([]);
    writeFileSync(file, 'one\ntwo\nthr');
    const tail = new Tail(file);
    expect(tail.read()).toEqual(['one', 'two']);
    expect(tail.read()).toEqual([]);
    appendFileSync(file, 'ee\nfour\n');
    expect(tail.read()).toEqual(['three', 'four']);
    // Replaced by a shorter file: read again.
    writeFileSync(file, 'new\n');
    expect(tail.read()).toEqual(['new']);
  });
});

/** A fake ~/.claude with one session (and agents) in a Conductor worktree. */
function fakeHome(): { home: string; session: string; agentsDir: string; add: (file: string, ...lines: string[]) => void } {
  const home = mkdtempSync(path.join(os.tmpdir(), 'klaud-claude-home-'));
  const folder = path.join(home, 'projects', CWD.replace(/[^a-zA-Z0-9]/g, '-'));
  const agentsDir = path.join(folder, SID, 'subagents');
  mkdirSync(agentsDir, { recursive: true });
  const session = path.join(folder, `${SID}.jsonl`);
  writeFileSync(session, '');
  return { home, session, agentsDir, add: (file, ...lines) => appendFileSync(file, lines.map((l) => `${l}\n`).join('')) };
}

const project = (over: Partial<Project> = {}): Project => ({
  id: 'p1',
  name: 'klaude',
  root: '/work/klaude/main',
  base: 'main',
  workspaces: [
    { id: 'w-main', projectRoot: '/work/klaude/main', name: 'main', path: '/work/klaude/main', kind: 'main', createdAt: 0, projectId: 'p1', external: false },
    { id: 'w-madrid', projectRoot: '/work/klaude/main', name: 'madrid', path: CWD, kind: 'worktree', createdAt: 0, projectId: 'p1', external: true },
    { id: 'w-own', projectRoot: '/work/klaude/main', name: 'own', path: '/work/klaude/own', kind: 'worktree', createdAt: 0, projectId: 'p1', external: false, sessionId: 'aaaaaaaa-0000-0000-0000-000000000000' },
  ],
  ...over,
});

describe('the watcher', () => {
  let now = T0 + 60_000;
  let fake: ReturnType<typeof fakeHome>;
  let store: Store;
  let notes: Array<{ title: string; body: string; failed: boolean }>;
  let w: ClaudeCodeWatcher;
  const sessions = (): readonly CcSession[] => store.getState().claudeCode.sessions;
  const tick = async (): Promise<void> => {
    await w.scan();
    w.poll();
    w.publish();
  };

  beforeEach(() => {
    now = T0 + 60_000;
    fake = fakeHome();
    store = new Store(initialState('room'));
    store.dispatch({ type: 'projects', projects: [project()] });
    notes = [];
    w = new ClaudeCodeWatcher({ home: fake.home, store, now: () => now, watch: false, publishMs: 0, notify: (n) => notes.push(n) });
  });
  afterEach(() => {
    w.stop();
    rmSync(fake.home, { recursive: true, force: true });
  });

  /** Files' times follow the fake clock. */
  const touch = (file: string, at = now): void => utimesSync(file, at / 1000, at / 1000);

  it('finds a live session, where it runs, its title and step; follows it as lines are added', async () => {
    fake.add(fake.session, JSON.stringify({ type: 'ai-title', aiTitle: 'Klaud plan' }), user('Make the sidebar draggable', T0), assistant([toolUse('t1', 'Read', { file_path: `${CWD}/src/core/store.ts` })], T0 + 1000));
    touch(fake.session, T0 + 1000);
    await tick();
    expect(sessions()).toHaveLength(1);
    const s = sessions()[0]!;
    expect(s).toMatchObject({ id: SID, title: 'Klaud plan', cwd: CWD, projectId: 'p1', workspaceId: 'w-madrid', status: 'working', step: 'Reading src/core/store.ts', steps: 2, startedAt: T0 });
    expect(sessionLive(s)).toBe(true);
    fake.add(fake.session, toolResult('t1', T0 + 2000), assistant([{ type: 'text', text: 'Done.' }], T0 + 3000, {}, 'end_turn'));
    touch(fake.session, T0 + 3000);
    await tick();
    expect(sessions()[0]).toMatchObject({ status: 'waiting', step: 'Done.', steps: 3 });
    const page = w.steps(SID);
    expect(page.steps.map((x) => x.kind)).toEqual(['user', 'tool', 'text']);
    expect(page.steps[1]!.status).toBe('done');
    // Quiet for a long time: gone from the list.
    now = T0 + 2 * 60 * 60_000;
    await tick();
    expect(sessions()).toEqual([]);
    expect(w.steps(SID).missing).toBe(true);
  });
});

describe('launching, the state and the API', () => {
  it('checks the arguments of claudeCode.steps', () => {
    expect(parseArgs('claudeCode.steps', [SID])).toEqual([SID]);
    expect(parseArgs('claudeCode.steps', [SID, 'a1', { after: 3 }])).toEqual([SID, 'a1', { after: 3 }]);
    expect(() => parseArgs('claudeCode.steps', ['../etc'])).toThrow();
    expect(() => parseArgs('claudeCode.steps', [SID, '../x'])).toThrow();
    expect(() => parseArgs('claudeCode.steps', [SID, 'a1', { limit: 1000 }])).toThrow();
  });
});
