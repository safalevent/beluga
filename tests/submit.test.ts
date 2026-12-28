import { describe, expect, it } from 'vitest';
import { Store, initialState, type View } from '../src/core/store.js';
import type { ClaudeSkill } from '../src/shared/skills.js';
import { apiProxy, type BelugaClient } from '../src/ipc/client.js';
import { submitTyped } from '../src/ui/submit.js';
import { screenOver } from './helpers.js';

describe('the first chat message', () => {
  it.each(['/deploy staging', '/git:sync main', '//review changes'])('starts a chat with the skill or custom command %s and the selected mode', (text) => {
    const domain = new Store(initialState('room'));
    domain.dispatch({ type: 'plan_mode', channel: 'draft', on: true });
    const { screen } = screenOver(domain);
    screen.dispatch({ type: 'view', view: { kind: 'draft', projectId: 'chats', dir: '/tmp/repo', back: { kind: 'overview' } } });
    const calls: Array<{ method: string; args: readonly unknown[] }> = [];
    const api = apiProxy(async (method, args) => {
      calls.push({ method, args });
    });
    submitTyped({ client: { store: screen, api } as BelugaClient, ui: () => ({}), patchUi: () => undefined, runUiAction: () => undefined }, text);
    expect(calls).toEqual([{ method: 'workspaces.startChat', args: ['chats', text.replace(/^\/\//, '/'), '/tmp/repo', { plan: true }] }]);
  });
});

describe('slash command routing', () => {
  it.each(['/help', '/plan on', '/model', '/graph overview', '/who'])('keeps the Beluga command %s in the command handler', (text) => {
    const calls = submitFrom({ kind: 'draft', projectId: 'chats', back: { kind: 'overview' } }, text);
    expect(calls).toEqual([{ method: 'session.submit', args: [text, { channel: 'draft', urgent: false }] }]);
  });
});

function submitFrom(view: View, text: string, skills: readonly ClaudeSkill[] | Error = []): Array<{ method: string; args: readonly unknown[] }> {
  const { screen } = screenOver(new Store(initialState('room')));
  screen.dispatch({ type: 'view', view });
  const calls: Array<{ method: string; args: readonly unknown[] }> = [];
  const api = apiProxy(async (method, args) => {
    calls.push({ method, args });
    if (method === 'claudeCode.skills' && skills instanceof Error) throw skills;
    return method === 'claudeCode.skills' ? skills : undefined;
  });
  submitTyped({ client: { store: screen, api } as BelugaClient, ui: () => ({}), patchUi: () => undefined, runUiAction: () => undefined }, text);
  return calls;
}
