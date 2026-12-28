import { describe, expect, it } from 'vitest';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Action, AppState } from '../src/core/store.js';
import type { MachineView } from '../src/machines/machines.js';
import { type RemoteSnapshot, type RemoteSource, snapshotOf, remoteOnlyProjects, TASK_LIMIT, remoteWorkIn, tasksOf, withoutWords } from '../packages/mac/src/machines/remote-work.js';

/**
 * Every computer in one sidebar and every list (BLG-785): each computer's worktrees and chats under
 * the project of the same name, its other projects, plans, sentinels, tasks and dashboards, all
 * tagged; an offline computer's kept, greyed, with when it was seen; and search finding them.
 */

const NOW = 1_800_000_000_000;
const machine = (id: string, name: string, over: Partial<MachineView> = {}): MachineView => ({ id, name, platform: 'linux', version: '0.6.2', pairedAt: 0, status: 'online', skew: 'same', ...over }) as MachineView;
const box = machine('a'.repeat(16), 'build-box');
const mini = machine('b'.repeat(16), 'Mac mini at home', { status: 'offline', lastSeen: NOW - 5 * 60_000 });

const snap: RemoteSnapshot = {
  projects: [
    { id: 'p1', name: 'bob-api', workspaces: [{ id: 'm', name: 'main', kind: 'main' }, { id: 'w1', name: 'retries', kind: 'worktree' }, { id: 'c1', name: 'How do deploys work?', kind: 'chat' }] },
    { id: 'p2', name: 'scraper', workspaces: [{ id: 'w2', name: 'nightly', kind: 'worktree' }] },
  ],
  plans: [{ id: 'pl1', title: 'Card checkout', projectId: 'p1', status: 'running' }],
  sentinels: [{ id: 's1', name: 'Watch the web', projectId: 'p2', paused: true }],
  tasks: [{ id: 't1', key: 'BOB-9', title: 'Rate-limit login', status: 'todo', projectId: 'p1' }],
  dashboards: [{ id: 'd1', name: 'Signups' }],
};
const sources: RemoteSource[] = [
  { machine: box, snapshot: snap, live: true, at: NOW },
  { machine: mini, snapshot: { ...snap, projects: [{ id: 'p9', name: 'bob-api', workspaces: [{ id: 'w9', name: 'old-branch', kind: 'worktree' }] }] }, live: false, at: NOW - 10 * 60_000 },
];

describe('every computer in the sidebar', () => {
  it('lists a computer’s worktrees and chats under the project of the same name, never its main folder', () => {
    const rows = remoteWorkIn({ name: 'bob-api' }, sources);
    expect(rows.map((r) => `${r.item.name}@${r.machine.name}${r.offline ? ' (offline)' : ''}`)).toEqual(['retries@build-box', 'How do deploys work?@build-box', 'old-branch@Mac mini at home (offline)']);
  });
});

describe('what happened last in a chat goes to the other computers', () => {
  const chats = { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [{ id: 'job', name: 'job', path: '/x/job', projectRoot: '', kind: 'chat', createdAt: 1, projectId: 'chats', external: false }] };
  const state = (...actions: object[]): AppState => [{ type: 'projects', projects: [chats] }, ...actions].reduce<AppState>((st, a) => reduceApp(st, a as Action), initialAppState('room'));
  const said = { type: 'chat', id: 'm1', from: 'mia', text: 'Ship the secret plan', ts: NOW - 60_000, byAgent: false, channel: 'ws:job' };

  it('is never in what is kept on disk', () => {
    const snapshot = snapshotOf(state(said), NOW);
    expect(JSON.stringify(withoutWords(snapshot))).not.toContain('secret plan');
    expect(withoutWords(snapshot).projects[0]!.workspaces[0]).toMatchObject({ id: 'job', name: 'job' });
  });
});

describe('matched by repository (BLG-1434)', () => {
  const clone: RemoteSource[] = [
    {
      machine: box,
      live: true,
      at: NOW,
      snapshot: {
        ...snap,
        projects: [
          { id: 'p1', name: 'bob-api-2', origin: 'git@github.com:bob/api.git', workspaces: [{ id: 'w1', name: 'retries', kind: 'worktree' }] },
          { id: 'p2', name: 'bob-api', origin: 'https://github.com/someone/else', workspaces: [{ id: 'w2', name: 'theirs', kind: 'worktree' }] },
          { id: 'p3', name: 'notes', workspaces: [{ id: 'w3', name: 'draft', kind: 'chat' }] },
        ],
      },
    },
  ];
  const local = { name: 'bob-api', origin: 'https://github.com/Bob/api' };

  it('a clone in a folder of another name goes under the project with the same origin, not one that only shares its name', () => {
    expect(remoteWorkIn(local, clone).map((t) => t.item.name)).toEqual(['retries']);
    expect(remoteOnlyProjects([local], clone).map((t) => t.item.name)).toEqual(['bob-api', 'notes']);
  });

  it('an older computer’s snapshot without origins takes them from what it says of its projects', () => {
    const old = { ...box, info: { projects: [{ name: 'bob-api-2', origin: 'https://github.com/bob/api.git' }] } } as unknown as MachineView;
    const src: RemoteSource[] = [{ machine: old, live: true, at: NOW, snapshot: { ...snap, projects: [{ id: 'p1', name: 'bob-api-2', workspaces: [{ id: 'w1', name: 'retries', kind: 'worktree' }] }] } }];
    expect(remoteWorkIn(local, src).map((t) => t.item.name)).toEqual(['retries']);
    expect(remoteOnlyProjects([local], src)).toEqual([]);
  });
});

describe('every task on every computer (BLG-1468)', () => {
  it('a computer sends all its tasks but the archived, keeping the newest past the limit', () => {
    const issue = (n: number, archived = false) => ({ id: `t${n}`, key: `BOB-${n}`, title: `Task ${n}`, status: 'todo', projectId: 'p1', ...(archived ? { archivedAt: 1 } : {}) }) as unknown as Parameters<typeof tasksOf>[0][number];
    const many = [issue(0, true), ...Array.from({ length: TASK_LIMIT + 5 }, (_, i) => issue(i + 1))];
    const sent = tasksOf(many);
    expect(sent).toHaveLength(TASK_LIMIT);
    expect(sent.some((t) => t.id === 't0')).toBe(false);
    expect(sent.at(-1)!.id).toBe(`t${TASK_LIMIT + 5}`);
  });
});
