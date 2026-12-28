import { describe, expect, it } from 'vitest';
import { RefTable } from '../src/companion/files.js';
import { ConvView } from '../src/companion/protocol.js';
import { type ViewContext, homeView, viewOf, workView } from '../src/companion/views.js';
import { type Action, Store, initialState } from '../src/core/store.js';
import { ASSISTANT_CHANNEL } from '../src/shared/assistant.js';

/**
 * "Your Mac" on the phone (BLG-47): its topic, its view (you can write in it, its outputs), Home's
 * entry, and that it isn't a project in Work. Asking in a project (BLG-69): a worktree, a plan or a
 * question. A project has no main conversation of its own (BLG-70).
 */

const ME = 'me';
const T0 = 1_760_000_000_000;
const worktree = (id: string, name: string, kind = 'worktree') => ({ id, projectRoot: '/p', projectId: 'p1', name, path: kind === 'main' ? '/p' : `/p/.w/${id}`, kind, createdAt: T0, external: false });

function state() {
  const store = new Store(initialState('room'));
  const run = (a: Action): void => store.dispatch(a);
  run({ type: 'identity', selfId: ME, isHost: true, home: '/Users/k' });
  run({ type: 'projects', projects: [{ id: 'p1', name: 'beluga', root: '/p', base: 'main', workspaces: [worktree('p1:main', 'beluga', 'main'), worktree('w1', 'login')] }] as never });
  run({ type: 'chat', id: 'c1', from: ME, text: 'What is using my CPU?', ts: T0, byAgent: false, channel: ASSISTANT_CHANNEL });
  run({ type: 'agent_event', owner: ME, requestId: 'r1', requester: ME, event: 'started', text: '', ts: T0 + 1, channel: ASSISTANT_CHANNEL, itemId: 'i1' });
  run({ type: 'agent_event', owner: ME, requestId: 'r1', requester: ME, event: 'tool', text: 'Bash ps -Ao pid,pcpu', ts: T0 + 2, channel: ASSISTANT_CHANNEL, itemId: 'i1' });
  return store;
}

const ctx = (): ViewContext => ({
  refs: new RefTable(() => 'ref00001'),
  mac: { name: 'Mac', version: '1' },
  outputs: (channel) => (channel === ASSISTANT_CHANNEL ? [{ path: '/Users/k/.beluga/assistant/work/.beluga/scratch/top.txt', size: 40, ts: T0 + 2, cwd: '/Users/k/.beluga/assistant/work' }] : []),
});

describe('no main conversation in a project (BLG-70)', () => {
  it('the main checkout is no conversation: not in Work, not on Home, nothing to send to', () => {
    const store = state();
    const s0 = store.getState();
    expect(workView(s0, ctx()).projects.flatMap((p) => p.conversations.map((c) => c.topic))).toEqual(['conv:ws:w1']);
    store.dispatch({ type: 'agent_event', owner: ME, requestId: 'r2', requester: ME, event: 'started', text: '', ts: T0 + 5, channel: 'ws:p1:main', itemId: 'i2' });
    const s = store.getState();
    expect(homeView(s, ctx()).running.map((r) => r.topic)).not.toContain('conv:ws:p1:main');
    expect((viewOf(s, ctx(), 'conv:ws:p1:main') as ConvView).canSend).toBe(false);
    expect(workView(s, ctx()).projects.flatMap((p) => p.conversations.map((c) => c.topic))).toEqual(['conv:ws:w1']);
  });
});
