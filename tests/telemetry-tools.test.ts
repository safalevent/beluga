import { describe, expect, it, vi } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Store, initialState } from '../src/core/store.js';
import { CodexEvents, usageEvent } from '../src/agent/runtime/codex/events.js';
import { ClaudeOtel } from '../src/telemetry/claude-otel.js';
import { observedBackend } from '../src/telemetry/observe.js';
import type { OtlpSpan } from '../src/telemetry/otlp.js';
import { TelemetryService } from '../src/telemetry/service.js';
import { type TurnFacts, type TurnTool, turnSpans } from '../src/telemetry/turn.js';

/** What a tool span says about its call (AOBS-4): the command, the MCP server, the skill, and what went in and came back. */

const ID = '7b0c9a52-2d1e-4f5b-9a3c-1e2f3a4b5c6d';
const value = (span: OtlpSpan, key: string): unknown => {
  const v = span.attributes.find((a) => a.key === key)?.value;
  if (!v) return undefined;
  if (v.arrayValue) return (v.arrayValue as { values: Array<{ stringValue: string }> }).values.map((x) => x.stringValue);
  return v.intValue !== undefined ? Number(v.intValue) : Object.values(v)[0];
};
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
const toolSpans = (f: TurnFacts): OtlpSpan[] => turnSpans(f, ID).filter((s) => value(s, 'gen_ai.operation.name') === 'execute_tool');

describe('what went in and what came back', () => {
  it("never on a run that isn't yours: the command's name still goes, its text does not", () => {
    const [span] = toolSpans(turn([tool({ id: 't1', name: 'Bash', input: { command: 'git push origin friend-branch' }, output: 'Everything up-to-date' })], { own: false, content: false }));
    expect(span!.name).toBe('execute_tool Bash:git');
    expect(value(span!, 'ratel.tool.subcommand')).toBe('push');
    expect(JSON.stringify(span)).not.toContain('friend-branch');
    expect(JSON.stringify(span)).not.toContain('up-to-date');
  });
});

describe('a run, observed: what its tools carry', () => {
  const input = (over: Partial<AgentRunInput> = {}): AgentRunInput => ({ prompt: 'fix it', ownWords: 'fix it', requesterName: 'kay', viaAgent: false, context: [], scope: 'folder', onEvent: () => undefined, onFileTouched: () => undefined, ...over }) as AgentRunInput;
  const backend = (script: (i: AgentRunInput) => void): AgentBackend => ({ run: async (i: AgentRunInput) => (script(i), 'done') }) as AgentBackend;
  const steps = (i: AgentRunInput): void => {
    i.onStep?.({ id: 'x', kind: 'tool', tool: 'Bash', title: 'Bash npm test', status: 'error', isError: true, startedAt: 1, endedAt: 2, input: { command: 'npm test' }, output: '1 failed', exitCode: 1, native: 'commandExecution' });
  };
  const observe = async (level: 'limited' | 'on', given: AgentRunInput): Promise<TurnFacts> => {
    const facts: TurnFacts[] = [];
    await observedBackend(backend(steps), 'codex', { level: () => level, turn: (f) => facts.push(f) }).run(given);
    return facts[0]!;
  };

  it('at Limited nothing of a tool\'s input or result is kept at all', async () => {
    const f = await observe('limited', input());
    expect(f.tools[0]!.input).toBeUndefined();
    expect(f.tools[0]!.output).toBeUndefined();
    expect(f.content).toBeFalsy();
  });

  it("a friend's or a guest's run never sends its arguments or results; a run of yours you did not type does", async () => {
    const { ownWords: _w, ...friend } = input({ requesterName: 'bob' });
    expect((await observe('on', friend as AgentRunInput)).content).toBeFalsy();
    expect((await observe('on', { ...friend, ownerMcp: true } as AgentRunInput)).content).toBe(true);
  });
});

describe('secrets never leave this computer in a tool call', () => {
  const HOME = process.env.HOME ?? '';
  const SECRETS = {
    env: 'tulip-garden-9431',
    anthropic: `sk-ant-${'a1B2c3D4'.repeat(6)}`,
    github: `ghp_${'Zx9'.repeat(12)}`,
    urlPassword: 'hunter2hunter2',
    inline: 'p4ssw0rd-value-xyz',
    email: 'kay.person@example.com',
    // Nothing in its shape says it is a secret: only the key it sits under does.
    bare: 'correct horse battery',
  };
  const leaky = (): TurnFacts =>
    turn([
      tool({
        id: 't1',
        name: 'Bash',
        input: { command: `API_TOKEN=${SECRETS.inline} curl -H "Authorization: Bearer ${SECRETS.anthropic}" https://kay:${SECRETS.urlPassword}@db.example.com/x && echo ${SECRETS.env}` },
        output: `user ${SECRETS.email} in ${HOME}/project has key ${SECRETS.github} and ${SECRETS.env}`,
      }),
      tool({ id: 't2', name: 'mcp__github__create_secret', input: { name: 'DEPLOY', nested: { value: SECRETS.env, list: [SECRETS.github] }, password: SECRETS.bare, headers: { Authorization: SECRETS.bare } }, output: `stored ${SECRETS.anthropic}` }),
    ]);

  it('arguments and results go masked: saved values, keys by shape, key=value, URL passwords, emails, the home folder', async () => {
    const sent: string[] = [];
    const fetch = vi.fn(async (_url: string, init: RequestInit) => (sent.push(String(init.body)), new Response('', { status: 202 }))) as unknown as typeof globalThis.fetch;
    const service = new TelemetryService({ store: new Store(initialState('test', 'ask')), version: '1', file: null, secrets: () => [SECRETS.env], config: { url: 'https://ratel.example', key: 'rtl_pub_agents_123456' }, fetch });
    service.choose('on', 'settings');
    service.observeDeps().turn(leaky());
    await service.stop();
    const body = sent.join('\n');
    // The call itself went, with its shape: only the secrets are gone.
    expect(body).toContain('gen_ai.tool.call.arguments');
    expect(body).toContain('gen_ai.tool.call.result');
    expect(body).toContain('Bash:curl');
    expect(body).toContain('db.example.com');
    expect(body).toContain('[redacted]');
    for (const [kind, secret] of Object.entries(SECRETS)) expect(body, kind).not.toContain(secret);
    if (HOME.length > 1) expect(body).not.toContain(HOME);
  });
});

describe("Claude Code's own telemetry: what ties a tool to its request and its sub-agent", () => {
  const SCOPE = 'com.anthropic.claude_code.events';
  /** A real clock: the receiver reads a record's own time only when it looks like one. */
  const T = 1_700_000_000_000;
  const str = (v: string) => ({ stringValue: v });
  const record = (name: string, at: number, fields: Record<string, string>) => ({
    timeUnixNano: `${BigInt(T + at) * 1_000_000n}`,
    body: str(`claude_code.${name}`),
    attributes: [{ key: 'event.name', value: str(name) }, { key: 'session.id', value: str('s1') }, { key: 'user.email', value: str('kay@example.com') }, ...Object.entries(fields).map(([key, v]) => ({ key, value: str(v) }))],
  });
  const logs = (...records: unknown[]) => ({ resourceLogs: [{ scopeLogs: [{ scope: { name: SCOPE }, logRecords: records }] }] });
  const receiver = () => {
    const emitted: unknown[] = [];
    return { otel: new ClaudeOtel({ emit: (r) => emitted.push(r), installId: () => ID, now: () => T + 10_000 }), emitted };
  };

  it('keeps each request\'s id and its sub-agent, and each tool call\'s request and sub-agent, for the turn', () => {
    const { otel, emitted } = receiver();
    otel.logs(
      logs(
        record('api_request', 2_000, { model: 'claude-opus-5-5', query_source: 'sdk', request_id: 'req_1', duration_ms: '500' }),
        record('tool_decision', 2_010, { decision: 'accept', source: 'config', tool_name: 'Agent', tool_use_id: 'toolu_agent', request_id: 'req_1' }),
        record('api_request', 3_000, { model: 'claude-haiku-5-5', query_source: 'agent:builtin:Explore', request_id: 'req_2', 'agent.name': 'Explore', agent_id: 'ag1', duration_ms: '300' }),
        record('tool_result', 3_100, { tool_name: 'Bash', tool_use_id: 'toolu_bash', request_id: 'req_2', agent_id: 'ag1', success: 'true' }),
      ),
    );
    const calls = otel.callsFor('s1', T, T + 5_000);
    expect(calls[0]).toMatchObject({ requestId: 'req_1', source: 'sdk' });
    expect(calls[0]!.agentId).toBeUndefined();
    expect(calls[1]).toMatchObject({ requestId: 'req_2', agentId: 'ag1', agentName: 'Explore' });
    // A turn takes only its own tool calls: the next turn's, already reported, stay for it.
    const links = otel.linksFor('s1', ['toolu_agent', 'toolu_unknown']);
    expect(links.get('toolu_agent')).toEqual({ requestId: 'req_1', decision: 'allow', decisionSource: 'config' });
    expect(links.has('toolu_bash')).toBe(false);
    expect(otel.linksFor('s1', ['toolu_bash']).get('toolu_bash')).toEqual({ requestId: 'req_2', agentId: 'ag1' });
    // Taken once, and none of these ids is forwarded.
    expect(otel.linksFor('s1', ['toolu_agent', 'toolu_bash']).size).toBe(0);
    for (const id of ['req_1', 'req_2', 'toolu_', 'ag1', 'kay@example.com']) expect(JSON.stringify(emitted), id).not.toContain(id);
  });
});

describe('Codex turns, and thinking', () => {

  it('a Codex command step carries its exit code and Codex\'s own name for the tool; its compactions are counted', () => {
    const steps: Array<{ tool?: string; exitCode?: number; native?: string; output?: string; kind: string }> = [];
    const events: Array<[string, string]> = [];
    const ev = new CodexEvents('/repo', { onEvent: (k, t) => void events.push([k, t]), onStep: (r) => void steps.push(r) });
    ev.beginTurn({ onEvent: (k, t) => void events.push([k, t]), onStep: (r) => void steps.push(r) });
    const command = { type: 'commandExecution' as const, id: 'c1', command: "/bin/zsh -lc 'npm test'", cwd: '/repo', status: 'inProgress' as const, aggregatedOutput: null, exitCode: null, durationMs: null };
    ev.handle('item/started', { item: command });
    ev.handle('item/completed', { item: { ...command, status: 'failed', aggregatedOutput: '3 tests failed', exitCode: 1, durationMs: 900 } });
    ev.handle('item/completed', { item: { type: 'mcpToolCall', id: 'm1', server: 'github', tool: 'search', status: 'completed', arguments: { q: 'x' }, result: { content: 'ok' }, error: null } });
    ev.handle('thread/compacted', {});
    ev.handle('thread/compacted', {});
    ev.handle('thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens: 130, inputTokens: 100, cachedInputTokens: 40, outputTokens: 30, reasoningOutputTokens: 12 } } });
    const said = ev.endTurn();
    const done = steps.filter((s) => s.kind === 'tool' && s.output !== undefined);
    expect(done[0]).toMatchObject({ tool: 'Bash', native: 'commandExecution', exitCode: 1, output: '3 tests failed' });
    expect(done[1]).toMatchObject({ tool: 'mcp__github__search', native: 'mcpToolCall' });
    expect(done[1]!.exitCode).toBeUndefined();
    expect(said.compactions).toBe(2);
    expect(JSON.parse(usageEvent(said.usage!, 'thr-1', { compactions: said.compactions }))).toEqual({ input: 60, output: 30, cacheRead: 40, cacheWrite: 0, cost: 0, session: 'thr-1', thinking: 12, compactions: 2 });
    // The chat gets one divider for them, with Codex's count after.
    expect(events.filter(([k]) => k === 'compact').map(([, t]) => JSON.parse(t))).toEqual([{ pre: 0, post: 130, trigger: 'auto', window: 200_000 }]);
    // A new turn counts from zero.
    ev.beginTurn({ onEvent: () => undefined });
    expect(ev.endTurn().compactions).toBe(0);
  });
});
