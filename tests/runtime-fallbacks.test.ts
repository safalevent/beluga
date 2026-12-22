import { describe, expect, it } from 'vitest';
import { createCodexBackend } from '../src/agent/runtime/codex/runner.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { fallbackFor, runtimeHere } from '../src/shared/runtime-fallbacks.js';
import { FakeCodex } from './fake-codex.js';
import { room } from './runtime-conformance.js';

/** BLG-461: what a Codex conversation does instead, and that the screens say it. */
const cwd = process.cwd();

describe('runtime fallbacks', () => {
  it('a conversation runs on its own agent, else your default, else Claude', () => {
    expect(runtimeHere({ runtime: 'codex' }, { defaultAgent: { runtime: 'claude' } })).toBe('codex');
    expect(runtimeHere(undefined, { defaultAgent: { runtime: 'codex' } })).toBe('codex');
    expect(runtimeHere(undefined, { agents: [{ runtime: 'codex' }] })).toBe('codex');
    expect(runtimeHere(undefined)).toBe('claude');
    expect(fallbackFor('claude', 'compact')).toBeUndefined();
    expect(fallbackFor('local', 'fork')).toBeUndefined();
  });

  it("a Codex fork starts its own thread instead of writing into the source's", async () => {
    const codex = new FakeCodex();
    const sessions: string[] = [];
    const events: Array<[string, string]> = [];
    const run = {
      prompt: 'hello',
      requesterName: 'kay',
      viaAgent: false,
      context: [],
      scope: 'full',
      signal: new AbortController().signal,
      onEvent: (k: string, t: string) => void events.push([k, t]),
      onFileTouched: () => undefined,
      canUseTool: async () => true,
      place: { cwd, additionalDirectories: [], autoEdit: true, resume: 'source-thread', forkSession: true, onSession: (id: string) => void sessions.push(id) },
    } as unknown as AgentRunInput;
    await createCodexBackend({ cwd, autoEdit: true, additionalDirectories: [], bridge: room, connect: codex.connect }).run(run);
    expect(codex.sent('thread/resume')).toHaveLength(0);
    expect(codex.sent('thread/start')).toHaveLength(1);
    expect(sessions[0]).not.toBe('source-thread');
    expect(events).toContainEqual(['progress', fallbackFor('codex', 'fork')]);
  });
});
