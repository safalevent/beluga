import { describe, expect, it } from 'vitest';
import { waitingIn } from '../src/core/chat-people.js';
import type { TaskView } from '../src/core/gateway/model.js';

/** Who's who in a chat with friends and what waits on whom (BLG-210): src/core/chat-people.ts, and runs of messages. */

const id = (c: string): string => c.repeat(32);
const CHAT = 'group:' + 'f'.repeat(32);
const task = (extra: Partial<TaskView>): TaskView => ({
  id: 't1',
  direction: 'sent',
  peerId: id('a'),
  peerName: 'Ata',
  kind: 'ask',
  ask: 'Run the tests in ata-api and tell me what fails',
  summary: 'run tests in ata-api',
  needs: [],
  by: 'agent',
  chat: CHAT,
  state: 'working',
  steps: [],
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});

describe('what waits on whom', () => {
  const secret = task({ id: 's1', direction: 'received', kind: 'file', state: 'awaiting_approval', path: '~/.ssh/id_ed25519', secret: { kind: 'ssh-key', label: 'your private SSH key id_ed25519' } });

  it('lists what waits on you first, then on the others, each pointing at its card', () => {
    const waiting = waitingIn({
      conversation: CHAT,
      tasks: [task({ id: 'r1', state: 'awaiting_approval' }), secret, task({ id: 'c1', state: 'confirm', chat: undefined, conversation: CHAT }), task({ id: 'gone', state: 'done' })],
      approvals: [
        { id: 'a1', title: 'Run npm test', channel: CHAT },
        { id: 'a2', title: 'A friend’s request', channel: CHAT, task: 's1' },
        { id: 'a3', title: 'Elsewhere', channel: 'ws:w1' },
      ],
    });
    expect(waiting.map((w) => w.kind)).toEqual(['secret', 'confirm', 'approval', 'request']);
    expect(waiting[0]!.target).toEqual({ kind: 'task', id: 's1' });
    expect(waiting[2]!.target).toEqual({ kind: 'attention', id: 'a1' });
  });
});
