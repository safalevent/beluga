import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { StepRecorder } from '../src/agent/step-recorder.js';
import { transcriptToTurns, type TranscriptMessage } from '../src/agent/transcript.js';
import { AgentHost, type AgentHostDeps } from '../src/core/agent-host.js';
import { StepBook, runKey } from '../src/core/step-book.js';
import { Store, initialState } from '../src/core/store.js';
import { STEPS_HANDLERS } from '../src/ipc/steps-handlers.js';
import type { Session } from '../src/core/session.js';
import { INPUT_TOTAL_MAX, type StepRecord, boundInput, redactSecrets } from '../src/shared/steps.js';

describe('bounds and redaction', () => {
  it('redacts tokens, keys and secret assignments, and leaves ordinary text alone', () => {
    const text = [
      'export ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnop',
      'curl -H "Authorization: Bearer abc.def.ghi" https://x',
      'GITHUB_TOKEN="ghp_0123456789abcdefghijABCDEFGHIJ" gh pr list',
      'aws AKIAABCDEFGHIJKLMNOP',
      '{"password": "hunter2", "user": "kay"}',
      'git log --author=bob --oneline',
    ].join('\n');
    const out = redactSecrets(text);
    expect(out).not.toMatch(/sk-ant-api03|abc\.def\.ghi|ghp_0123|AKIAABCD|hunter2/);
    expect(out).toContain('ANTHROPIC_API_KEY=[redacted]');
    expect(out).toContain('"user": "kay"');
    expect(out).toContain('git log --author=bob --oneline');
  });

  it('redacts RevenueCat secret keys bare, in a Bearer header and in an assignment, but not ordinary words', () => {
    const rc = ['sk', 'AbCdEfGhIjKlMnOpQrStUvWx'].join('_');
    const out = redactSecrets([`key ${rc} here`, `curl -H "Authorization: Bearer ${rc}" https://api`, `REVENUECAT_API_KEY=${rc}`, 'rename task_name_value and risk_assessment_value_long'].join('\n'));
    expect(out).not.toContain(rc);
    expect(out).not.toContain('AbCdEfGh');
    expect(out).toContain('REVENUECAT_API_KEY=[redacted]');
    expect(out).toContain('task_name_value');
    expect(out).toContain('risk_assessment_value_long');
    // Bare, with nothing else on the line that would also trigger a header/assignment rule.
    expect(redactSecrets(`key ${rc} here`)).toBe('key [redacted] here');
  });

  it('bounds tool input: secret keys hidden, long strings cut, the whole kept small', () => {
    const b = boundInput({ command: 'npm test', api_key: 'xyz', content: 'x'.repeat(40_000), nested: { token: 't', ok: 1 } });
    expect(b.input.command).toBe('npm test');
    expect(b.input.api_key).toBe('[redacted]');
    expect((b.input.nested as Record<string, unknown>).token).toBe('[redacted]');
    expect((b.input.content as string).length).toBeLessThan(17_000);
    expect(b.truncated).toBe(true);
    const many = boundInput(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, 'y'.repeat(15_000)])));
    expect(JSON.stringify(many.input).length).toBeLessThanOrEqual(INPUT_TOTAL_MAX);
  });
});

describe('StepRecorder (SDK messages → step records)', () => {
  const setup = () => {
    let t = 1000;
    const out: StepRecord[] = [];
    const rec = new StepRecorder({ cwd: '/repo', emit: (r) => out.push(r), now: () => t });
    return { rec, out, tick: (ms: number) => (t += ms), latest: (id: string) => [...out].reverse().find((r) => r.id === id) };
  };

  it('marks failed tools, redacts their output and titles, and tags sub-agent steps', () => {
    const { rec, latest } = setup();
    rec.observe({ type: 'assistant', parent_tool_use_id: 'task1', message: { content: [{ type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'TOKEN=abc123 deploy' } }] } });
    rec.observe({ type: 'user', parent_tool_use_id: 'task1', message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', is_error: true, content: 'failed with key sk-ant-xyz12345678' }] } });
    const r = latest('tu2')!;
    expect(r).toMatchObject({ status: 'error', isError: true, parent: 'task1' });
    expect(r.title).toBe('Bash TOKEN=[redacted] deploy');
    expect((r.input as { command: string }).command).toBe('TOKEN=[redacted] deploy');
    expect(r.output).toBe('failed with key [redacted]');
  });
});

describe('StepBook (the details beside the chat)', () => {
  const rec = (id: string, extra: Partial<StepRecord> = {}): StepRecord => ({ id, kind: 'tool', tool: 'Bash', title: `Bash ${id}`, status: 'done', startedAt: 1, input: { command: id }, output: `out ${id}`, ...extra });

  it('saves runs to disk and reads them back after a restart', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-steps-'));
    const book = new StepBook(dir);
    book.put('k', rec('a'));
    book.flush('k');
    await vi.waitFor(() => expect(readdirSync(dir)).toEqual([expect.stringMatching(/\.json$/)]));
    const again = new StepBook(dir);
    expect(again.get('k', 'a')).toMatchObject({ output: 'out a' });
    expect(again.page('k').steps).toHaveLength(1);
    // A broken file is no details, not a crash.
    writeFileSync(path.join(dir, readdirSync(dir)[0]!), '{nope');
    expect(new StepBook(dir).page('k')).toMatchObject({ missing: true });
  });
});

describe('agent.steps / agent.step', () => {
  const setup = () => {
    const store = new Store(initialState('room'));
    const host = new AgentHost({ store, selfId: () => 'me' } as unknown as AgentHostDeps);
    const event = (owner: string, requestId: string, channel = 'ws:1') => store.dispatch({ type: 'agent_event', owner, requestId, requester: owner, event: 'started', text: '', ts: 1, channel });
    const itemOf = (requestId: string) => store.getState().log.find((l) => l.type === 'agent' && l.requestId === requestId)!;
    const session = { host } as unknown as Session;
    return { store, host, event, itemOf, session };
  };

  it("serves your own Claude's steps by chat item, never someone else's", () => {
    const { host, event, itemOf, session } = setup();
    event('me', 'r1');
    event('bob', 'r2');
    host.steps.put(runKey('r1'), { id: 'tu1', kind: 'tool', tool: 'Bash', title: 'Bash ls', status: 'done', startedAt: 1, output: 'a\nb' });
    host.steps.put(runKey('r2'), { id: 'tu9', kind: 'tool', tool: 'Bash', title: 'Bash cat secrets', status: 'done', startedAt: 1, output: 'x' });
    const mine = STEPS_HANDLERS['agent.steps'](session, 'ws:1', itemOf('r1').id, undefined);
    expect(mine.steps.map((x) => x.id)).toEqual(['tu1']);
    expect(STEPS_HANDLERS['agent.step'](session, 'ws:1', itemOf('r1').id, 'tu1')).toMatchObject({ output: 'a\nb' });
    expect(STEPS_HANDLERS['agent.steps'](session, 'ws:1', itemOf('r2').id, undefined)).toMatchObject({ missing: true, steps: [] });
    expect(STEPS_HANDLERS['agent.step'](session, 'ws:1', itemOf('r2').id, 'tu9')).toBeUndefined();
    // The wrong conversation finds nothing.
    expect(STEPS_HANDLERS['agent.steps'](session, 'room', itemOf('r1').id, undefined)).toMatchObject({ missing: true });
  });
});

describe('transcripts → the same step records', () => {
  const msg = (type: TranscriptMessage['type'], content: unknown, extra: Partial<TranscriptMessage> = {}): TranscriptMessage => ({ type, message: { content }, parent_tool_use_id: null, ...extra });

  it('maps tool calls, their results and thinking for each imported turn', () => {
    const { items, steps } = transcriptToTurns(
      [
        msg('user', 'fix the login bug'),
        msg('assistant', [{ type: 'thinking', thinking: 'Check login.ts first.' }, { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/wt/src/login.ts' } }]),
        msg('user', [{ type: 'tool_result', tool_use_id: 'tu1', content: '1\texport {}' }]),
        msg('assistant', [{ type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'npm test' } }]),
        msg('user', [{ type: 'tool_result', tool_use_id: 'tu2', is_error: true, content: 'FAIL' }]),
        msg('assistant', [{ type: 'text', text: 'Fixed.' }]),
      ],
      { selfId: 'me', selfName: 'kay', cwd: '/wt', start: 0, end: 1000 },
    );
    const turn = items.find((i) => i.type === 'agent')!;
    expect(turn.type === 'agent' && turn.steps).toEqual(['Read src/login.ts', 'Bash npm test']);
    expect(steps[turn.id]).toMatchObject([
      { kind: 'thinking', text: 'Check login.ts first.', title: 'Thought' },
      { id: 'tu1', kind: 'tool', tool: 'Read', status: 'done', output: '1\texport {}', input: { file_path: '/wt/src/login.ts' } },
      { id: 'tu2', status: 'error', isError: true, output: 'FAIL' },
    ]);
  });
});

