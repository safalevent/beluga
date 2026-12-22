import { describe, expect, it } from 'vitest';
import type { FactoryView } from '../src/shared/factory.js';
import { workCounts, workLine } from '../packages/mac/src/factory/page/page-model.js';

/** The factory page's Work (BLG-1639): counts only what you may see, and what runs now. */

const YOU = 'you0000000000000';
const MIA = 'mia0000000000000';
const THEO = 'theo000000000000';

const view = (role: 'admin' | 'member'): FactoryView =>
  ({
    name: 'lucebox',
    you: { peerId: YOU, role, signIns: [] },
    members: [
      { peerId: YOU, name: 'Kayra', role, online: true, running: 0, queued: 0 },
      { peerId: MIA, name: 'Mia', role: 'member', online: true, running: 0, queued: 0 },
      { peerId: THEO, name: 'Theo', role: 'member', online: false, running: 0, queued: 0 },
    ],
    items: [
      { item: { kind: 'worktree', id: 'w-mia-open' }, title: 'webhooks', project: 'bob-api', owned: { owner: MIA, access: 'open', letIn: [] }, running: true },
      { item: { kind: 'chat', id: 'c-mine-private' }, title: 'pricing', owned: { owner: YOU, access: 'private', letIn: [] }, running: false },
      { item: { kind: 'worktree', id: 'w-theo-claimed' }, title: 'add-auth', owned: { owner: THEO, access: 'claimed', letIn: [] }, running: false },
      { item: { kind: 'chat', id: 'c-theo-private' }, title: 'secret plan', owned: { owner: THEO, access: 'private', letIn: [] }, running: false },
      { item: { kind: 'chat', id: 'c-mia-let-in' }, title: 'review', owned: { owner: MIA, access: 'private', letIn: [YOU] }, running: false },
      { item: { kind: 'plan', id: 'p1' }, title: 'Not work rows', owned: { owner: MIA, access: 'open', letIn: [] }, running: false },
    ],
    queue: [{ id: 'ws:w-mia-open', what: 'webhooks', owner: MIA, runsWith: { kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b' }, state: 'running', position: 0, at: 1 }],
    runners: [],
  }) as unknown as FactoryView;

describe('the factory page’s Work', () => {
  it('counts for a member only what they may see: not someone else’s Private, unless let in', () => {
    expect(workCounts(view('member'))).toEqual({ chats: 2, worktrees: 2, running: 1 });
  });

  it('counts everything for an admin, as the factory does', () => {
    expect(workCounts(view('admin'))).toEqual({ chats: 3, worktrees: 2, running: 1 });
  });

  it('says the counts in words, and nothing when there is no work', () => {
    expect(workLine({ chats: 3, worktrees: 1, running: 2 })).toBe('3 chats, 1 worktree · 2 running');
    expect(workLine({ chats: 0, worktrees: 2, running: 0 })).toBe('2 worktrees');
    expect(workLine({ chats: 0, worktrees: 0, running: 0 })).toBeUndefined();
  });
});
