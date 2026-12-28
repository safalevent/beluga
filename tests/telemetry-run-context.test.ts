import { describe, expect, it, vi } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Store, initialState } from '../src/core/store.js';
import { type ObserveDeps, observedBackend } from '../src/telemetry/observe.js';
import { TelemetryService } from '../src/telemetry/service.js';
import type { OtlpSpan } from '../src/telemetry/otlp.js';
import { type TurnFacts, type TurnTool, turnSpans } from '../src/telemetry/turn.js';

/** What a turn says around its tool calls (AOBS-6): where it ran, waits for a person, compactions, hooks, the tools it had. */

const ID = '7b0c9a52-2d1e-4f5b-9a3c-1e2f3a4b5c6d';
type Event = NonNullable<OtlpSpan['events']>[number];
const plain = (v: Record<string, unknown> | undefined): unknown => {
  if (!v) return undefined;
  if (v.arrayValue) return (v.arrayValue as { values: Array<{ stringValue: string }> }).values.map((x) => x.stringValue);
  return v.intValue !== undefined ? Number(v.intValue) : Object.values(v)[0];
};
const value = (span: OtlpSpan | Event, key: string): unknown => plain(span.attributes.find((a) => a.key === key)?.value);
const tool = (over: Partial<TurnTool> & Pick<TurnTool, 'id' | 'name'>): TurnTool => ({ startedAt: 2_000, endedAt: 2_500, ok: true, ...over });
const turn = (tools: readonly TurnTool[], over: Partial<TurnFacts> = {}): TurnFacts => ({
  runtime: 'claude',
  model: 'claude-opus-5-5',
  session: 'sess-1',
  startedAt: 1_000,
  endedAt: 9_000,
  outcome: 'ok',
  usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost: 0.02 },
  tools,
  own: true,
  content: true,
  place: 'worktree',
  subagents: 0,
  compactions: 0,
  promptChars: 20,
  answerChars: 30,
  ...over,
});
const op = (f: TurnFacts, name: string): OtlpSpan[] => turnSpans(f, ID).filter((s) => value(s, 'gen_ai.operation.name') === name);

describe('waiting for a person', () => {
  const ask = tool({ id: 'q1', name: 'AskUserQuestion', startedAt: 2_000, endedAt: 302_100, ok: false, error: 'denied' });

  it("the question's words go only on a run whose content may go (never a friend's or a guest's)", () => {
    const f = turn([ask], { content: false, own: false, waits: [{ kind: 'question', tool: 'AskUserQuestion', startedAt: 2_050, endedAt: 4_050, outcome: 'answered', question: 'Which database?' }] });
    expect(JSON.stringify(turnSpans(f, ID))).not.toContain('Which database?');
    expect(value(op(f, 'execute_tool')[0]!, 'ratel.wait.human_ms')).toBe(2_000);
  });
});

describe('what a call changed', () => {
  it('an edit says the kind of file and how many lines went in and out; never the path', () => {
    const [edit, write, multi] = op(
      turn(
        [
          tool({ id: 'e1', name: 'Edit', input: { file_path: '/repo/src/secret-plan/Auth.TS', old_string: 'a\nb\nc', new_string: 'a\nB\nc\nd' } }),
          tool({ id: 'w1', name: 'Write', input: { file_path: '/repo/README.md', content: 'one\ntwo\nthree\n' } }),
          tool({ id: 'm1', name: 'MultiEdit', input: { file_path: '/repo/Makefile', edits: [{ old_string: 'x', new_string: 'x\ny' }, { old_string: 'p\nq', new_string: 'p' }] } }),
        ],
        { content: false },
      ),
      'execute_tool',
    );
    expect(value(edit!, 'ratel.tool.file_ext')).toBe('ts');
    expect(value(edit!, 'ratel.tool.lines_added')).toBe(2);
    expect(value(edit!, 'ratel.tool.lines_removed')).toBe(1);
    expect(value(write!, 'ratel.tool.file_ext')).toBe('md');
    expect(value(write!, 'ratel.tool.lines_added')).toBe(3);
    expect(value(write!, 'ratel.tool.lines_removed')).toBeUndefined();
    expect(value(multi!, 'ratel.tool.file_ext')).toBeUndefined();
    expect(value(multi!, 'ratel.tool.lines_added')).toBe(1);
    expect(value(multi!, 'ratel.tool.lines_removed')).toBe(1);
    expect(JSON.stringify([edit, write, multi])).not.toMatch(/secret-plan|README|Makefile/);
  });
});

describe('a run, observed: what happens around its tools', () => {
  const input = (over: Partial<AgentRunInput> = {}): AgentRunInput => ({ prompt: 'fix it', ownWords: 'fix it', requesterName: 'kay', viaAgent: false, context: [], scope: 'folder', onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true, ...over }) as AgentRunInput;
  const backend = (script: (i: AgentRunInput) => void | Promise<void>): AgentBackend => ({ run: async (i: AgentRunInput) => (await script(i), 'done') }) as AgentBackend;
  const observe = async (script: (i: AgentRunInput) => void | Promise<void>, given: AgentRunInput, deps: Partial<ObserveDeps> = {}, clock?: { now: number }): Promise<TurnFacts> => {
    const facts: TurnFacts[] = [];
    await observedBackend(backend(script), 'claude', { level: () => 'on', turn: (f) => facts.push(f), ...(clock ? { now: () => clock.now } : {}), ...deps }).run(given);
    // A turn whose session has reports to wait for is told a moment later.
    await vi.waitFor(() => expect(facts).toHaveLength(1));
    return facts[0]!;
  };

  it('times each wait for a person: an approval, a .env file, a question, a plan; and what the person said', async () => {
    const clock = { now: 1_000 };
    const later = <T,>(ms: number, v: T) => async (): Promise<T> => ((clock.now += ms), v);
    const f = await observe(
      async (i) => {
        await i.canUseTool('Bash', { command: 'git push' });
        await i.canUseTool('Bash', { command: 'rm -rf x' });
        await i.canUseSecret?.('Read', { file_path: '.env' });
        await i.askUser?.({ kind: 'question', questions: [{ question: 'Which database?', header: 'DB', options: [], multiSelect: false }] });
        await i.askUser?.({ kind: 'question', questions: [{ question: 'Still there?', header: '', options: [], multiSelect: false }] });
        await i.askUser?.({ kind: 'plan', plan: 'step one' });
      },
      input({
        canUseTool: vi.fn().mockImplementationOnce(later(4_000, true)).mockImplementationOnce(later(2_000, false)),
        canUseSecret: later(1_500, true),
        askUser: vi
          .fn()
          .mockImplementationOnce(later(9_000, { kind: 'answers', answers: { 'Which database?': 'Postgres' } }))
          .mockImplementationOnce(later(300_000, { kind: 'skip' }))
          .mockImplementationOnce(later(7_000, { kind: 'plan', approve: false, feedback: 'no' })),
      }),
      {},
      clock,
    );
    expect(f.waits).toEqual([
      { kind: 'permission', tool: 'Bash', startedAt: 1_000, endedAt: 5_000, outcome: 'approved' },
      { kind: 'permission', tool: 'Bash', startedAt: 5_000, endedAt: 7_000, outcome: 'declined' },
      { kind: 'secret', tool: 'Read', startedAt: 7_000, endedAt: 8_500, outcome: 'approved' },
      { kind: 'question', tool: 'AskUserQuestion', startedAt: 8_500, endedAt: 17_500, outcome: 'answered', question: 'Which database?' },
      { kind: 'question', tool: 'AskUserQuestion', startedAt: 17_500, endedAt: 317_500, outcome: 'timeout', question: 'Still there?' },
      { kind: 'plan', tool: 'ExitPlanMode', startedAt: 317_500, endedAt: 324_500, outcome: 'declined' },
    ]);
    // The answer, the plan and the command are never kept.
    for (const leak of ['Postgres', 'step one', 'rm -rf']) expect(JSON.stringify(f.waits)).not.toContain(leak);
  });

  it("a friend's or a guest's run keeps how long it waited, never what was asked", async () => {
    const { ownWords: _w, ...friend } = input({ requesterName: 'bob', askUser: async () => ({ kind: 'skip' }) });
    const clock = { now: 0 };
    const f = await observe(async (i) => { const p = i.askUser?.({ kind: 'question', questions: [{ question: 'Secret plan?', header: '', options: [], multiSelect: false }] }); clock.now = 900; await p; }, friend as AgentRunInput, {}, clock);
    expect(f.waits).toEqual([{ kind: 'question', tool: 'AskUserQuestion', startedAt: 0, endedAt: 900, outcome: 'skipped' }]);
  });
});

describe('the daemon ties them together', () => {
  it('the service says where a run is from the projects and the board, and masks what a wait asked', async () => {
    const s = new Store(initialState('test', 'ask'));
    const ws = { id: 'w1', projectId: 'p1', projectRoot: '/code/beluga', name: 'aobs-6', path: '/wt/aobs-6', kind: 'worktree', branch: 'feat/aobs-6', createdAt: 1, external: false };
    s.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'beluga', root: '/code/beluga', base: 'main', workspaces: [ws] }] } as never);
    s.dispatch({ type: 'board_init', state: { enabled: true, issues: [{ id: 'i1', key: 'AOBS-6', worktrees: ['w1'], pr: { number: 579, url: 'https://github.com/o/r/pull/579', state: 'OPEN', title: 't', draft: true, checks: 'none' } }], projects: {}, autoTasks: false } } as never);
    const bodies: string[] = [];
    const fetch = vi.fn(async (_u: string, init: RequestInit) => (bodies.push(String(init.body)), new Response('', { status: 202 }))) as unknown as typeof globalThis.fetch;
    const service = new TelemetryService({ store: s, version: '1', file: null, secrets: () => ['hunter2-secret'], config: { url: 'https://ratel.example', key: 'rtl_pub_xxxxxxxx' }, fetch });
    service.choose('on', 'settings');
    const place = { cwd: '/wt/aobs-6/src', additionalDirectories: [], autoEdit: true, onSession: () => undefined };
    expect(service.observeDeps().context?.({ place } as unknown as AgentRunInput)).toEqual({ repo: 'beluga', branch: 'feat/aobs-6', worktree: 'aobs-6', task: 'AOBS-6', pr: 579 });
    expect(service.observeDeps().context?.({ place: { ...place, cwd: '/elsewhere' } } as unknown as AgentRunInput)).toBeUndefined();
    service.observeDeps().turn(turn([tool({ id: 'q1', name: 'AskUserQuestion' })], { waits: [{ kind: 'question', tool: 'AskUserQuestion', startedAt: 2_050, endedAt: 2_400, outcome: 'answered', question: 'Is the password hunter2-secret?' }] }));
    await service.stop();
    expect(bodies.join('')).toContain('ratel.wait.question');
    expect(bodies.join('')).not.toContain('hunter2-secret');
  });
});
