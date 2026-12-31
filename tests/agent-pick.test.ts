import { describe, expect, it, vi } from 'vitest';
import type { AgentRef } from '../src/protocol.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { type PickerState, agentPickerIn, pickAction } from '../src/shared/agent-picker.js';

/** Which agent a chat runs on when you pick one, or change your default (BLG-1974). */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex' };
const model = (value: string) => ({ value, label: value || 'Default', description: '' });
const state = (prefs: PickerState['prefs']): PickerState => ({
  runtimes: [{ id: 'claude', label: 'Claude', available: true }, { id: 'codex', label: 'Codex', available: true, models: [model('')] }],
  models: [model(''), model('opus')],
  prefs,
  projects: [{ id: 'p', name: 'api', workspaces: [{ id: 'a' }] }],
});

describe('a chat’s agent', () => {
  it('is its project’s when it picked none, so picking your own default there is a change of agent', () => {
    const picker = agentPickerIn(state({ projectAgents: { api: CODEX } }), 'ws:a');
    expect(picker.runtime).toBe('codex');
    expect(pickAction(picker, picker.groups.find((g) => g.runtime === 'claude')!, '')).toEqual({ kind: 'agent', agent: { runtime: 'claude', label: 'Claude' } });
  });

  it('picked is kept as a pick, also when it is your default now', () => {
    const picker = agentPickerIn({ ...state({ defaultAgent: CODEX }), projects: [{ id: 'p', workspaces: [{ id: 'a', agent: { runtime: 'claude', label: 'Claude' } }] }] }, 'ws:a');
    expect(pickAction(picker, picker.groups.find((g) => g.isDefault)!, '')).toEqual({ kind: 'agent', agent: CODEX });
  });

  it('stays when your default changes, once it has started', () => {
    const keepAgent = vi.fn();
    const list = [{ name: 'api', workspaces: [{ id: 'started', sessionId: 's' }, { id: 'new' }, { id: 'picked', sessionId: 's', agent: CODEX }] }];
    const controller = Object.assign(Object.create(WorkspaceController.prototype) as object, { deps: { manager: { list, keepAgent } }, show: () => undefined }) as unknown as WorkspaceController;
    controller.keepStartedAgents({ model: 'opus' }, { defaultAgent: CODEX });
    expect(keepAgent.mock.calls).toEqual([['started', { runtime: 'claude', label: 'Claude', model: 'opus' }]]);
  });
});
