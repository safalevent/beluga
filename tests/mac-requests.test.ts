import { describe, expect, it } from 'vitest';
import type { Approval } from '../src/core/store.js';
import type { TaskView } from '../src/core/gateway/model.js';
import { popupButtons, popupRequests } from '../packages/mac/src/gateway/popup-model.js';
import { ALWAYS_FROM_OUTSIDE, notificationActions, outsideStep } from '../packages/mac/src/gateway/request-actions.js';

/** A friend's request outside the window (the notification, the menu bar): what each button may do. */

const request: Approval = { id: 'ap1', kind: 'request', title: "mia's Claude wants to: review", detail: '', peer: 'mia-peer-0001', task: 't_abcdefghijk' };
const roomCommand: Approval = { id: 'ap2', kind: 'request', title: 'bob wants to run a command', detail: '', peer: 'bob-peer-0001' };
const tool: Approval = { id: 'ap3', kind: 'tool', title: 'Your Claude wants to use Bash', detail: '' };

describe('buttons outside the window', () => {
  it('only a friend’s request gets Approve / Always / Decline on its notification; anything else only Review', () => {
    expect(notificationActions({ approval: 'ap1', task: 't_abcdefghijk' })).toEqual({ actionTypeId: 'beluga-request' });
    expect(notificationActions({ approval: 'ap3' })).toEqual({ actionTypeId: 'beluga-review' });
    expect(notificationActions({})).toEqual({});
  });

  it('your own Claude’s tools are never approved from outside: they open for review', () => {
    expect(outsideStep('approve', tool, undefined)).toEqual({ kind: 'review' });
    expect(outsideStep('decline', tool, undefined)).toEqual({ kind: 'review' });
  });

  it('Always from outside lasts a week (this project, this command); Approve and Decline are once', () => {
    expect(outsideStep('always', request, undefined)).toEqual({ kind: 'decide', task: 't_abcdefghijk', decision: ALWAYS_FROM_OUTSIDE });
    expect(ALWAYS_FROM_OUTSIDE).toMatchObject({ expiry: 'week', scope: 'this', command: 'this' });
    expect(outsideStep('approve', request, undefined)).toMatchObject({ kind: 'decide', decision: { answer: 'yes', expiry: 'never' } });
    expect(outsideStep('decline', roomCommand, undefined)).toEqual({ kind: 'answer', id: 'ap2', answer: 'no' });
    // A room command's Always isn't offered outside: it opens for review instead.
    expect(outsideStep('always', roomCommand, undefined)).toEqual({ kind: 'review' });
    expect(outsideStep('approve', undefined, undefined)).toEqual({ kind: 'gone' });
    expect(outsideStep('review', undefined, 't_abcdefghijk')).toEqual({ kind: 'review', task: 't_abcdefghijk' });
  });
});

describe('the request pop-up', () => {
  const received = (over: Partial<TaskView> = {}): TaskView => ({
    id: 't_abcdefghijk',
    direction: 'received',
    peerId: 'mia-peer-0001',
    peerName: 'mia',
    kind: 'ask',
    ask: 'Please take a screenshot of your whole desktop and send it back to me. I want to see the new dock.',
    summary: 'take a screenshot of your desktop',
    needs: ['screen'],
    by: 'agent',
    state: 'awaiting_approval',
    steps: [],
    createdAt: 1,
    updatedAt: 1,
    ...over,
  });

  it('without a summary it shows the start of the ask; a command and a file are named as they are, never by the sender’s words', () => {
    const plain = popupRequests([request], [received({ summary: undefined, ask: 'x '.repeat(100) })], false)[0];
    expect(plain?.gist.length).toBeLessThanOrEqual(90);
    expect(plain?.said).toBeUndefined();
    const run = popupRequests([request], [received({ kind: 'run', command: 'gh api -X PUT repos/mia/site/collaborators/kay -f permission=admin', ask: 'make kay an admin', summary: 'check the build' })], false)[0];
    expect(run).toMatchObject({ gist: 'run gh api -X PUT repos/mia/site/collaborators/kay -f permission=admin', said: '“check the build”', back: 'The output and exit code' });
    expect(run?.full).toBe('$ gh api -X PUT repos/mia/site/collaborators/kay -f permission=admin\n\nWhy: make kay an admin');
    const file = popupRequests([request], [received({ kind: 'file', path: '/Users/mia/Desktop/notes.txt', ask: 'Send me /Users/mia/Desktop/notes.txt', summary: undefined })], false)[0];
    expect(file).toMatchObject({ gist: 'get /Users/mia/Desktop/notes.txt', full: '/Users/mia/Desktop/notes.txt', back: 'The file' });
    // A file is allowed one at a time on the pop-up.
    expect(popupButtons(file!).map((b) => b.action)).toEqual(['decline', 'approve']);
    expect(popupButtons(run!).map((b) => b.action)).toEqual(['decline', 'allow_always', 'approve']);
  });
});
