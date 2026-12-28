import os from 'node:os';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';
import { CompletionError, type CompletionRequest } from '../src/agent/runtime/types.js';
import { sideCalls } from '../src/agent/side-calls.js';

// Claude Code for claudeComplete: records what it was started with, answers as scripted.
const claude: { options?: Options; prompt?: unknown; result: object } = { result: {} };
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt, options }: { prompt: unknown; options: Options }) =>
    (async function* () {
      claude.options = options;
      claude.prompt = prompt;
      yield { type: 'result', session_id: 's', ...claude.result };
    })(),
}));
const { claudeComplete } = await import('../src/agent/runtime/claude/complete.js');

/** Another runtime: answers from a script, keeps every request. */
function fakeRuntime(answer: (req: CompletionRequest) => string | Error) {
  const asked: CompletionRequest[] = [];
  const complete = async (req: CompletionRequest): Promise<string> => {
    asked.push(req);
    const said = answer(req);
    if (said instanceof Error) throw said;
    return said;
  };
  return { asked, calls: sideCalls(complete, '/room', 'their-model') };
}

describe('side calls on any runtime (a fake one here)', () => {
  it('names a worktree and a plan, with no tools', async () => {
    const { asked, calls } = fakeRuntime((req) => (req.system.includes('worktrees') ? 'Fix Login Redirect' : 'Card checkout for launch.'));
    expect(await calls.nameTask('please fix the login redirect')).toBe('fix-login-redirect');
    expect(await calls.titlePlan('take card payments')).toBe('Card checkout for launch');
    // Never in the room's folder: the model borrows words from that folder's name for a task that says little (B2-82).
    expect(asked.map((r) => [r.cwd, r.model, r.tools])).toEqual([
      [os.tmpdir(), 'haiku', undefined],
      [os.tmpdir(), 'haiku', undefined],
    ]);
  });

  it('falls back to the local name when the runtime fails', async () => {
    const { calls } = fakeRuntime(() => new CompletionError('failed'));
    expect(await calls.nameTask('please fix the login redirect')).toBe('fix-login-redirect');
    expect(await calls.titlePlan('x')).toBeUndefined();
  });
});

describe('claudeComplete', () => {
  it('starts Claude Code with no settings, no session and only the tools given', async () => {
    claude.result = { subtype: 'success', is_error: false, result: 'fix-it' };
    const said = await claudeComplete({ prompt: 'name it', system: 'You name.', cwd: '/x', model: 'haiku', tools: ['Read'], vetTool: (tool) => ({ allow: tool === 'Read', reason: tool === 'Read' ? 'Reading.' : 'No.' }), maxTurns: 3 }, '/bin/claude');
    expect(said).toBe('fix-it');
    expect(claude.prompt).toBe('name it');
    expect(claude.options).toMatchObject({ cwd: '/x', model: 'haiku', tools: ['Read'], maxTurns: 3, settingSources: [], persistSession: false, systemPrompt: 'You name.', pathToClaudeCodeExecutable: '/bin/claude' });
    const hook = claude.options?.hooks?.PreToolUse?.[0]?.hooks[0];
    expect(await hook?.({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} } as never, 't', { signal: new AbortController().signal })).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'No.' } });
  });

  it.each([
    'Failed to authenticate. OAuth session expired. Please log in again.',
  ])('rejects a flagged error regardless of provider wording: %s', async (result) => {
    claude.result = { subtype: 'success', is_error: true, result };
    await expect(claudeComplete({ prompt: 'p', system: 's', cwd: '/x' })).rejects.toMatchObject({ kind: 'failed' });
  });

  it('says why there is no answer', async () => {
    claude.result = { subtype: 'error_max_turns' };
    await expect(claudeComplete({ prompt: 'p', system: 's', cwd: '/x' })).rejects.toMatchObject({ kind: 'max_turns' });
    claude.result = { subtype: 'error_during_execution' };
    await expect(claudeComplete({ prompt: 'p', system: 's', cwd: '/x' })).rejects.toMatchObject({ kind: 'failed' });
  });
});
