import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunInput, FollowUp } from '../src/agent/types.js';
import { setupModel } from '../src/agent/runtime/claude/default-model.js';
import { room } from './runtime-conformance.js';

const sdk = vi.hoisted(() => ({ options: undefined as Options | undefined, switched: [] as Array<string | undefined>, open: false }));
const LIST = [
  { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default (recommended)', description: 'Opus 5.6 · For complex work', supportedEffortLevels: ['low', 'max'] },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Fastest for quick answers' },
];
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Options }) => {
    sdk.options = options;
    const run = (async function* () {
      for await (const _ of prompt) {
        yield { type: 'system', subtype: 'init', session_id: 's1' };
        yield { type: 'system', subtype: 'background_tasks_changed', tasks: sdk.open ? [{ task_id: 'a', task_type: 'local_agent' }] : [] };
        yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', modelUsage: {}, total_cost_usd: 0, session_id: 's1' };
      }
    })();
    return Object.assign(run, { supportedModels: async () => LIST, interrupt: async () => undefined, setModel: async (m?: string) => void sdk.switched.push(m), setPermissionMode: async () => undefined, close: () => undefined });
  },
}));
const { createClaudeBackend } = await import('../src/agent/runtime/claude/runner.js');

let home: string;
const settings = (value: object): void => writeFileSync(path.join(home, 'settings.json'), JSON.stringify(value));
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'beluga-default-model-'));
  vi.stubEnv('BELUGA_CLAUDE_HOME', home);
  vi.stubEnv('ANTHROPIC_MODEL', '');
  Object.assign(sdk, { options: undefined, switched: [], open: false });
});
afterEach(() => vi.unstubAllEnvs());

const backend = () => createClaudeBackend({ cwd: home, autoEdit: false, additionalDirectories: [], bridge: room });
const input = (resume?: string, more: Partial<AgentRunInput> = {}): AgentRunInput => ({
  prompt: 'hi', requesterName: 'me', viaAgent: false, ownerMcp: true, context: [], scope: 'full', signal: new AbortController().signal,
  onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true,
  place: { cwd: home, autoEdit: false, additionalDirectories: [], ...(resume ? { resume } : {}), onSession: () => undefined }, ...more,
});

describe('the Default model', () => {
  it('is the account’s in the picker, or the one your setup names, with its efforts', async () => {
    expect((await backend().listModels!())![0]).toMatchObject({ value: '', description: 'Opus 5.6 · For complex work', efforts: ['low', 'max'] });
    for (const setup of [{ model: 'haiku' }, { model: 'opus', env: { ANTHROPIC_MODEL: 'claude-haiku-5-5' } }]) {
      settings(setup);
      const [first] = (await backend().listModels!())!;
      expect(first).toEqual({ value: '', label: 'Default', description: 'Haiku 5.5 · From your Claude Code setup' });
    }
  });

  it('is asked for by name when a conversation goes on, as Claude Code would keep its last model', async () => {
    await backend().run(input());
    expect(sdk.options?.model).toBeUndefined();
    await backend().run(input('s1'));
    expect(sdk.options?.model).toBe('default');
    settings({ model: 'sonnet' });
    await backend().run(input('s1'));
    expect(sdk.options?.model).toBe('sonnet');
    // A friend's run doesn't load your settings.
    await backend().run(input('s1', { ownerMcp: false, guest: true }));
    expect(sdk.options?.model).toBe('default');
    await backend().run(input('s1', { model: 'haiku' }));
    expect(sdk.options?.model).toBe('haiku');
  });

  it('picked while a run is open, switches it to the one your setup names', async () => {
    settings({ model: 'sonnet' });
    sdk.open = true;
    let into: ((f: FollowUp) => boolean) | undefined;
    const ended = backend().run(input(undefined, { model: 'haiku', onFollowUps: (send) => void (into = send ?? into) }));
    await vi.waitFor(() => expect(into).toBeDefined());
    sdk.open = false;
    into!({ prompt: 'and now', model: '', requesterName: 'me', viaAgent: false, context: [], onEvent: () => undefined, onDone: () => undefined, onError: () => undefined } as unknown as FollowUp);
    await ended;
    expect(sdk.switched).toEqual(['sonnet']);
  });

  it('on another subscription, takes your settings’ model but none of the variables', () => {
    settings({ model: 'sonnet', env: { ANTHROPIC_MODEL: 'haiku' } });
    expect(setupModel({ settings: true, subscribed: true, env: { ANTHROPIC_MODEL: 'opus' } })).toBe('sonnet');
    expect(setupModel({ settings: false, env: { ANTHROPIC_MODEL: 'opus' } })).toBe('opus');
  });
});
