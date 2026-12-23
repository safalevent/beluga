import { describe, expect, it } from 'vitest';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Action, AppState } from '../src/core/store.js';
import type { MachineView } from '../src/machines/machines.js';
import { type RemoteSnapshot, type RemoteSource, snapshotOf, remoteDashboards, remoteOnlyProjects, remotePlans, remoteSentinels, remoteChats, TASK_LIMIT, remoteTasks, remoteTasksIn, remoteWorkIn, tasksOf, withoutWords } from '../packages/mac/src/machines/remote-work.js';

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

  it('a computer’s chats outside a project go under Chats, never as a project or under one named Chats (BLG-1426)', () => {
    const chats = { id: 'chats', name: 'Chats', workspaces: [{ id: 'c9', name: 'Plan the week', kind: 'chat' as const }] };
    const withChats: RemoteSource[] = [{ machine: box, snapshot: { ...snap, projects: [...snap.projects, chats] }, live: true, at: NOW }];
    expect(remoteChats(withChats).map((t) => t.item.name)).toEqual(['Plan the week']);
    expect(remoteWorkIn({ name: 'Chats' }, withChats)).toEqual([]);
    expect(remoteOnlyProjects([{ name: 'bob-api' }], withChats).map((t) => t.item.name)).toEqual(['scraper']);
  });

  it('a computer’s projects this Mac doesn’t have show on their own', () => {
    expect(remoteOnlyProjects([{ name: 'bob-api' }], sources).map((t) => `${t.item.name}@${t.machine.name}`)).toEqual(['scraper@build-box']);
  });
});

describe('a chat’s worktrees go to the other computers with it', () => {
  const w = (id: string, over: object) => ({ id, name: id, path: `/x/${id}`, projectRoot: '/api', kind: 'worktree', createdAt: 1, projectId: 'api', external: false, ...over });
  const state = (chat: object = {}, prefs: object = {}): AppState =>
    [
      { type: 'projects', projects: [{ id: 'chats', name: 'Chats', root: '', base: '', workspaces: [w('job', { kind: 'chat', projectId: 'chats', worktrees: ['tree'], ...chat })] }, { id: 'api', name: 'api', root: '/api', base: '', workspaces: [w('tree', { chat: 'job' }), w('task', { startedInChat: 'ws:job' })] }] },
      { type: 'prefs', prefs: { agentThreads: false, chatCategories: false, ...prefs } },
    ].reduce<AppState>((st, a) => reduceApp(st, a as Action), initialAppState('room'));
  const links = (st: AppState) => Object.fromEntries(snapshotOf(st, NOW).projects.flatMap((p) => p.workspaces).map((x) => [x.id, [x.chat, x.under]]));

  it('one it works in opens the chat; one it started as a task only sits under it', () => {
    const want = { job: [undefined, undefined], tree: ['job', 'job'], task: [undefined, 'job'] };
    expect(links(state())).toEqual(want);
    // That computer's own categories don't flatten it here.
    expect(links(state({}, { chatCategories: true }))).toEqual(want);
  });

  it('a chat settled there is Settled here with its own categories off, until it has news', () => {
    const settled = { ...state(), triage: { 'ws:job': { settled: { at: NOW, why: 'you' as const } } } };
    const category = (st: AppState) => snapshotOf(st, NOW).projects[0]!.workspaces[0]!.place?.category;
    expect(category(settled)).toBe('settled');
    expect(category(reduceApp(settled, { type: 'chat', id: 'm1', from: 'mia', text: 'One more thing', ts: NOW + 1, byAgent: false, channel: 'ws:job' } as Action))).toBe('active');
  });

  it('one a thread works in stays off the list, as the thread does', () => {
    const thread = { parent: 'ws:lead', parentTitle: 'lead', root: 'ws:lead', depth: 1, task: 't', startedAt: 1, owed: [] };
    const st = state({ thread }, { agentThreads: true });
    const withLead = { ...st, projects: st.projects.map((p) => (p.id === 'chats' ? { ...p, workspaces: [...p.workspaces, w('lead', { kind: 'chat', projectId: 'chats' })] } : p)) } as unknown as AppState;
    expect(Object.keys(links(withLead)).sort()).toEqual(['lead', 'task']);
  });
});

describe('what happened last in a chat goes to the other computers', () => {
  const chats = { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [{ id: 'job', name: 'job', path: '/x/job', projectRoot: '', kind: 'chat', createdAt: 1, projectId: 'chats', external: false }] };
  const state = (...actions: object[]): AppState => [{ type: 'projects', projects: [chats] }, ...actions].reduce<AppState>((st, a) => reduceApp(st, a as Action), initialAppState('room'));
  const said = { type: 'chat', id: 'm1', from: 'mia', text: 'Ship the secret plan', ts: NOW - 60_000, byAgent: false, channel: 'ws:job' };
  const running = (text: string, steps: string[]) => ({ ...state(said), log: [...state(said).log, { type: 'agent', id: 'r1', channel: 'ws:job', status: 'text', text, steps, subagents: [], prompt: 'go', ts: NOW - 1000 }] }) as unknown as AppState;
  const lineOf = (st: AppState, now = NOW) => snapshotOf(st, now).projects[0]!.workspaces[0]!.line;

  it('its last words, its step while it works, and how it stands before anything is said', () => {
    expect(lineOf(state(said))).toBe('Ship the secret plan');
    expect(lineOf(running('', ['Read a.ts']))).not.toBe('Ship the secret plan');
    expect(lineOf(state())).toBe('New chat');
  });

  it('stays the same while the answer streams and the clock runs, so the lists aren’t drawn again', () => {
    const at = (text: string, now: number) => JSON.stringify(snapshotOf(running(text, ['Read a.ts']), now).projects);
    expect(at('Half an', NOW)).toBe(at('Half an answer, then more', NOW + 5000));
    const silent = { ...state(), log: [{ ...said, text: '' }] } as unknown as AppState;
    expect(lineOf(silent, NOW)).toBe(lineOf(silent, NOW + 3_600_000));
  });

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

  it('without an origin on either side it goes by name', () => {
    expect(remoteWorkIn({ name: 'notes', origin: 'git@github.com:me/notes.git' }, clone).map((t) => t.item.name)).toEqual(['draft']);
    expect(remoteWorkIn({ name: 'bob-api-2' }, clone).map((t) => t.item.name)).toEqual(['retries']);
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

  it('tasks match this Mac’s project by origin, and one this Mac has itself isn’t listed twice', () => {
    const src: RemoteSource[] = [{ machine: box, live: true, at: NOW, snapshot: { ...snap, projects: [{ id: 'p1', name: 'bob-api-2', origin: 'git@github.com:bob/api.git', workspaces: [] }], tasks: [snap.tasks[0]!, { id: 't2', key: 'BOB-10', title: 'Mine too', status: 'todo', projectId: 'p1' }] } }];
    const local = [{ name: 'bob-api', origin: 'https://github.com/bob/api' }];
    expect(remoteTasksIn(local, src, new Set(['t2'])).map((t) => [t.item.key, t.item.project])).toEqual([['BOB-9', 'bob-api-2']]);
    expect(remoteTasksIn([{ name: 'bob-api' }], src)).toEqual([]);
  });
});

describe('every list', () => {
  it('plans, sentinels, tasks and dashboards come tagged, with their project there', () => {
    expect(remotePlans([sources[0]!]).map((t) => [t.item.title, t.item.project, t.machine.name])).toEqual([['Card checkout', 'bob-api', 'build-box']]);
    expect(remoteSentinels([sources[0]!]).map((t) => [t.item.name, t.item.project, t.item.paused])).toEqual([['Watch the web', 'scraper', true]]);
    expect(remoteTasks([sources[0]!]).map((t) => [t.item.key, t.item.project])).toEqual([['BOB-9', 'bob-api']]);
    expect(remoteDashboards([sources[0]!]).map((t) => t.item.name)).toEqual(['Signups']);
  });
});
