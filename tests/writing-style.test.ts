import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState, prefsFrom } from '../src/core/store.js';
import { Settings } from '../src/shared/settings-schema.js';
import { waitFor } from './helpers.js';

/**
 * BLG-1083: your agents write their prose in plain, controlled English after ASD-STE100
 * (Simplified Technical English). Plain English by default, Strict to the letter, or Off.
 */

describe('the writing style setting', () => {
  it('is Plain English until you pick another, and an unknown value reads as Plain', () => {
    expect(Settings.parse({}).writingStyle).toBe('plain');
    expect(Settings.parse({ writingStyle: 'shakespeare' }).writingStyle).toBe('plain');
    expect(Settings.parse({ writingStyle: 'off' }).writingStyle).toBe('off');
    expect(prefsFrom({}).writingStyle).toBe('plain');
    expect(prefsFrom({ writingStyle: 'strict' }).writingStyle).toBe('strict');
  });
});

describe('what a run is told', () => {
  const host = (style?: 'plain' | 'strict' | 'off') => {
    const store = new Store(initialState('room', 'auto', style ? { writingStyle: style } : undefined));
    const runs: AgentRunInput[] = [];
    const agent: AgentBackend = {
      async run(input: AgentRunInput) {
        runs.push(input);
        return 'ok';
      },
    };
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-writing-'));
    const h = new AgentHost({
      store,
      selfId: () => 'me',
      send: () => true,
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
      workspaces: { place: () => ({ cwd: dir, additionalDirectories: [], autoEdit: true, onSession: () => undefined }), refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
    });
    return async (): Promise<AgentRunInput> => {
      await h.onAgentRequest('me', { kind: 'agent_request', requestId: `r-${style ?? 'default'}`, prompt: 'explain it', viaAgent: false, channel: 'ws:tree', urgent: false, plan: false });
      await waitFor(() => runs.length > 0);
      return runs[0]!;
    };
  };

  it('your agent gets Plain by default, Strict when you pick it, and nothing when Off', async () => {
    expect((await host()()).writingBrief).toContain('80% of the way');
    expect((await host('strict')()).writingBrief).toContain('at most 20 words');
    expect((await host('off')()).writingBrief).toBeUndefined();
  });
});
