import { describe, expect, it } from 'vitest';
import type { MachineView } from '../src/machines/machines.js';
import { type RemoteNode } from '../packages/mac/src/machines/remote-nesting.js';
import type { FactoryView } from '../src/shared/factory.js';
import { HERE, ME, MINE_ONLY, type PlaceFilter, factorySource, hereShows, inboxShows, placeShows } from '../packages/mac/src/factory/sidebar/sidebar-model.js';
import { factoryGroupsOf, ownListSources } from '../packages/mac/src/factory/sidebar/factory-groups.js';
import { factoryInboxRows, factorySecondLine } from '../packages/mac/src/factory/sidebar/factory-inbox.js';
import { IDLE_SIGNAL } from '../packages/mac/src/layout/attention-model.js';
import { type RemoteSnapshot, remoteChats, remoteWorkIn, sourcesOf } from '../packages/mac/src/machines/remote-work.js';
import { meOn } from '../src/shared/factory.js';
import { factoryMachineId } from '../packages/mac/src/machines/runs-on-model.js';
import { type PlaceFactory, buildPlaces, placeMachines } from '../src/shared/places.js';

const withPlaces = (factories: readonly PlaceFactory[]): MachineView[] => placeMachines(buildPlaces({ name: 'This Mac', platform: 'macos' }, [], factories), []);

/**
 * A factory's work in the sidebar with your own (BLG-1587): which rows a filter shows, how Group By
 * regroups them, and a factory's chats and worktrees turned into its computer's rows with their marks.
 */

const YOU = 'you0000000000000';
const MIA = 'mia0000000000000';
const BOX = 'b'.repeat(16);
const FACTORY = `${BOX}${'0'.repeat(48)}`;
const MINI = 'm'.repeat(16);

const rows = [
  { id: 'local-chat', place: HERE, person: ME },
  { id: 'mini-wt', place: MINI, person: ME },
  { id: 'my-factory-chat', place: FACTORY, person: ME },
  { id: 'mia-wt', place: FACTORY, person: MIA },
];
const ids = (list: ReadonlyArray<{ id: string }>): string[] => list.map((r) => r.id);
const shown = (f: PlaceFilter): string[] => ids(rows.filter((r) => placeShows(f, r)));

describe('the place filter', () => {
  it('narrows to one place', () => {
    expect(shown({ whose: 'everyone', place: FACTORY, group: 'none' })).toEqual(['my-factory-chat', 'mia-wt']);
    expect(shown({ whose: 'mine', place: FACTORY, group: 'none' })).toEqual(['my-factory-chat']);
    expect(hereShows({ whose: 'mine', place: FACTORY, group: 'none' })).toBe(false);
  });
});

const factory: Pick<FactoryView, 'id' | 'name' | 'items' | 'members'> = {
  id: FACTORY,
  name: 'build-box',
  members: [
    { peerId: YOU, name: 'Ada', role: 'admin', online: true, running: 0, queued: 0 },
    { peerId: MIA, name: 'Mia', role: 'member', online: true, running: 0, queued: 0 },
  ],
  items: [
    { item: { kind: 'chat', id: 'c-mine' }, title: 'How do deploys work?', project: 'bob-api', owned: { owner: YOU, access: 'open', letIn: [] }, running: false },
    { item: { kind: 'worktree', id: 'w-mia' }, title: 'add-auth', project: 'bob-api', owned: { owner: MIA, access: 'claimed', letIn: [] }, running: true },
    { item: { kind: 'worktree', id: 'w-private' }, title: 'pricing', project: 'landing', owned: { owner: MIA, access: 'private', letIn: [YOU] }, running: false },
    { item: { kind: 'plan', id: 'p1' }, title: 'Card checkout', project: 'bob-api', owned: { owner: MIA, access: 'open', letIn: [] }, running: true },
    { item: { kind: 'sentinel', id: 's1' }, title: 'Nightly', owned: { owner: YOU, access: 'open', letIn: [] }, running: false },
  ],
};
const box = { id: BOX, name: 'build-box', platform: 'linux', version: '0.6.2', pairedAt: 0, status: 'online', skew: 'same', info: { projects: [{ name: 'bob-api', origin: 'git@github.com:team/bob-api.git' }] } } as unknown as MachineView;
const src = {
  machine: box,
  live: true,
  snapshot: {
    projects: [{ id: 'chats', name: 'Chats', workspaces: [{ id: 'c-new', name: 'Started just now', kind: 'chat' as const }] }],
    plans: [],
    sentinels: [],
    tasks: [],
    dashboards: [],
  },
};

describe('a factory’s chats and worktrees as its computer’s rows', () => {
  const { source, marks } = factorySource(src, factory, YOU);

  it('puts each under its project, matched by origin, and a chat started there under Chats', () => {
    const inBob = remoteWorkIn({ name: 'bob-api-local', origin: 'https://github.com/team/bob-api' }, [source]);
    expect(inBob.map((t) => t.item.id)).toEqual(['c-mine', 'w-mia']);
    expect(remoteChats([source]).map((t) => t.item.id)).toEqual(['c-new']);
  });

  it('marks whose each is and who may work on it', () => {
    expect(marks.get('c-mine')).toMatchObject({ person: ME, owner: 'You', access: 'open', place: FACTORY });
    expect(marks.get('w-mia')).toMatchObject({ person: MIA, owner: 'Mia', access: 'claimed' });
    expect(marks.get('w-private')).toMatchObject({ access: 'private' });
    expect(marks.get('c-new')).toMatchObject({ person: ME });
  });

  it('shows what you did while it was away, whatever its screen last said: a deleted chat goes with its worktrees, a settled one is Settled', () => {
    const row = (id: string, under?: string) => ({ id, name: id, kind: 'chat' as const, place: { category: 'active' as const, handRaised: false, sortAt: 1 }, ...(under ? { under } : {}) });
    const seen = { ...src, snapshot: { ...src.snapshot, projects: [{ id: 'chats', name: 'Chats', workspaces: [row('c-del'), row('w-under', 'c-del'), row('c-set'), row('c-stay')] }] } };
    const later = [{ id: 'c-del', name: 'x', change: 'delete' as const }, { id: 'c-set', name: 'y', change: 'settle' as const, sent: true as const }];
    const rows = factorySource(seen, { ...factory, items: [], later }, YOU).source.snapshot!.projects.flatMap((p) => p.workspaces);
    expect(rows.map((w) => [w.id, w.place?.category])).toEqual([['c-set', 'settled'], ['c-stay', 'active']]);
  });

  it('leaves out what a sentinel had made there, known from its screen or from your copy of its runs', () => {
    const seen = factorySource({ ...src, snapshot: { ...src.snapshot, ofSentinels: ['c-mine'] } }, factory, YOU);
    expect(seen.marks.has('c-mine')).toBe(false);
    const { source, marks } = factorySource(src, factory, YOU, new Set(['c-new', 'w-mia']));
    expect([...marks.keys()]).toEqual(expect.not.arrayContaining(['c-new', 'w-mia']));
    expect(remoteChats([source])).toEqual([]);
  });
});

describe('a member’s factory in the sidebar, with no computer of their own', () => {
  // machines.list leaves the factory out: it is never a member's paired computer.
  const machines = withPlaces([{ ...factory, online: true }]);
  const kept = new Map([[factoryMachineId(factory), { snapshot: src.snapshot, at: 1 }]]);
  const [only] = sourcesOf(machines, kept, () => true);

  it('lists the chat started there and the factory’s items, marked, with and without its filter', () => {
    const { source, marks } = factorySource(only!, factory, YOU);
    expect(remoteChats([source]).map((t) => t.item.id)).toEqual(['c-new']);
    expect(marks.get('c-new')).toMatchObject({ person: ME, place: FACTORY, factoryName: 'build-box' });
    expect(remoteWorkIn({ name: 'bob-api' }, [source]).map((t) => t.item.id)).toEqual(['c-mine', 'w-mia']);
    for (const filter of [MINE_ONLY, { ...MINE_ONLY, place: FACTORY }]) expect(placeShows(filter, marks.get('c-new')!)).toBe(true);
  });
});

describe('the sidebar’s Factories section (BLG-1629)', () => {
  const full = { ...factory, online: true } as unknown as FactoryView;
  const { source, marks: byId } = factorySource(src, factory, YOU);
  const marks = new Map([...byId].map(([id, m]) => [`${BOX}/${id}`, m]));
  const [group] = factoryGroupsOf([full], [source], marks, factoryMachineId);

  describe('project work on a factory is in both places (project-work-both-places)', () => {
    const isFactory = (id: string): boolean => id === BOX;
    const own = (withMine: boolean) => ownListSources([source], isFactory, withMine);
    const bob = { name: 'bob-api-local', origin: 'https://github.com/team/bob-api' };

    it('shows a chat with no project in your own Chats too when Show Factory Work With My Own is on', () => {
      expect(remoteChats(own(true)).map((t) => t.item.id)).toEqual(['c-new']);
      expect(remoteWorkIn(bob, own(true)).map((t) => t.item.id)).toEqual(['c-mine', 'w-mia']);
    });
  });

});

describe('another member’s chat that lets you in is in your category lists', () => {
  const lists = (you: FactoryView['you'], items = factory.items, snapshot: RemoteSnapshot = src.snapshot) => {
    const f = { ...factory, items, you, online: true } as unknown as FactoryView;
    const { source, marks: byId } = factorySource({ ...src, snapshot }, f, YOU);
    const marks = new Map([...byId].map(([id, m]) => [`${BOX}/${id}`, m]));
    const [group] = factoryGroupsOf([f], [source], marks, factoryMachineId);
    const rows = factoryInboxRows([group!], () => IDLE_SIGNAL);
    return { group: group!, marks: byId, rows, inbox: rows.map((r) => r.node.row.item.id) };
  };
  const now: FactoryView['you'] = { peerId: YOU, role: 'member', signIns: [], sortsLetIn: true };

  it('stays its owner’s and in Others, and one that doesn’t let you in stays out', () => {
    const { group, marks, inbox } = lists(now);
    expect(inbox).toEqual(['c-mine', 'c-new', 'w-private']);
    expect(group.others.map((n) => n.row.item.id)).toEqual(['w-mia', 'w-private']);
    expect(marks.get('w-private')).toMatchObject({ person: MIA, owner: 'Mia', letIn: true });
    const mark = marks.get('w-private')!;
    expect([MINE_ONLY, { ...MINE_ONLY, person: ME }, { ...MINE_ONLY, person: MIA }, { ...MINE_ONLY, place: MINI }].map((f) => inboxShows(f, mark))).toEqual([true, false, true, false]);
    expect(placeShows(MINE_ONLY, mark)).toBe(false);
  });

  it('leaves when the access goes, and never comes from an older factory, whose record is the owner’s', () => {
    const out = factory.items.map((it) => ({ ...it, owned: { ...it.owned, letIn: [] } }));
    expect(lists(now, out).inbox).toEqual(['c-mine', 'c-new']);
    expect(lists({ peerId: YOU, role: 'member', signIns: [] }).inbox).toEqual(['c-mine', 'c-new']);
  });

  it('has the same second line as your own: where it lives, and what happened last there', () => {
    const work = { ...src.snapshot, projects: [{ id: 'p2', name: 'landing', workspaces: [{ id: 'w-private', name: 'pricing', kind: 'worktree' as const, line: 'Three plans, not two' }] }] };
    expect(lists(now, factory.items, work).rows.map((r) => factorySecondLine(r)).at(-1)).toEqual({ where: 'landing', line: 'Three plans, not two' });
  });
});

describe('the second line of your factory chat in the Inbox', () => {
  const second = (id: string, line: string | undefined, over: { live?: boolean; running?: boolean } = {}) => {
    const project = id === 'c-new' ? { id: 'chats', name: 'Chats' } : { id: 'p1', name: 'bob-api' };
    const snapshot = { ...src.snapshot, projects: [{ ...project, workspaces: [{ id, name: id, kind: 'chat' as const, ...(line ? { line } : {}) }] }] };
    const f = { ...factory, items: factory.items.filter((it) => it.item.id === id).map((it) => ({ ...it, running: over.running ?? false })) };
    const { source, marks } = factorySource({ machine: { ...box, lastSeen: 1 }, live: over.live ?? true, snapshot }, f, YOU);
    const groups = factoryGroupsOf([{ ...f, online: true } as unknown as FactoryView], [source], new Map([...marks].map(([k, m]) => [`${BOX}/${k}`, m])), factoryMachineId);
    const [row] = factoryInboxRows(groups, (t) => (t.offline ? IDLE_SIGNAL : (t.item.signal ?? IDLE_SIGNAL)));
    return factorySecondLine(row!, 5 * 60_000);
  };

  it('says where it lives and what happened last there', () => {
    expect(second('c-mine', 'From main, on every push.')).toEqual({ where: 'bob-api', line: 'From main, on every push.' });
    expect(second('c-new', 'Hello')).toEqual({ where: 'Chats', line: 'Hello' });
  });

  it('offline, says so and never what it was doing; with no words yet, only what the factory says', () => {
    expect(second('c-mine', 'Running the tests', { live: false, running: true })).toEqual({ where: 'bob-api', line: 'build-box · offline, seen 5 min ago' });
    expect(second('c-mine', undefined, { running: true })).toEqual({ where: 'bob-api', line: 'Working' });
    expect(second('c-mine', undefined)).toEqual({ where: 'bob-api', line: '' });
  });
});

describe('a member’s factory chats stay in the sidebar once the factory lists them', () => {
  // At first the app knows the factory only as joined (no items): the chats come from its screen, as yours.
  const machines = withPlaces([{ ...factory, online: true }]);
  const kept = new Map([[factoryMachineId(factory), { snapshot: { ...src.snapshot, projects: [{ id: 'chats', name: 'Chats', workspaces: [{ id: 'c-mine', name: 'How do deploys work?', kind: 'chat' as const }] }] }, at: 1 }]]);
  const [only] = sourcesOf(machines, kept, () => true);
  const listed = { ...factory, items: factory.items.filter((it) => it.item.id === 'c-mine').map((it) => ({ ...it, project: undefined })) };
  const mine = (f: typeof factory, self: string | undefined): boolean => {
    const { marks } = factorySource(only!, f, meOn({ you: { role: 'member', signIns: [], ...(f === listed ? { peerId: YOU } : {}) } }));
    return placeShows(MINE_ONLY, marks.get('c-mine')!);
  };

  it('shows it as yours before and after the factory lists it (opening a chat asks again), even when this app’s own network id differs', () => {
    expect(mine({ ...factory, items: [] }, undefined)).toBe(true);
    expect(mine(listed, undefined)).toBe(true);
    expect(mine(listed, 'other-network-id-0')).toBe(true);
  });
});

describe('one job on a factory is one row', () => {
  const own = { owner: YOU, access: 'open' as const, letIn: [] };
  const item = (kind: 'chat' | 'worktree', id: string, project?: string, chat?: string): FactoryView['items'][number] => ({ item: { kind, id }, title: id, ...(project ? { project } : {}), ...(chat ? { chat } : {}), owned: own, running: false });
  const jobs = (items: FactoryView['items'], snapshot?: typeof src.snapshot) => {
    const f = { ...factory, items };
    const { source, marks } = factorySource({ machine: box, live: true, ...(snapshot ? { snapshot } : {}) }, f, YOU);
    const keyed = new Map([...marks].map(([id, m]) => [`${BOX}/${id}`, m]));
    return { source, group: factoryGroupsOf([{ ...f, online: true } as unknown as FactoryView], [source], keyed, factoryMachineId)[0]! };
  };
  const tree = (nodes: readonly RemoteNode[]): unknown[] => nodes.map((n) => (n.children.length ? [n.row.item.id, ...tree(n.children)] : n.row.item.id));
  const two = [item('chat', 'job'), item('worktree', 'w-api', 'api', 'job'), item('worktree', 'w-web', 'web', 'job'), item('worktree', 'loose', 'api')];

  it('stands for its worktrees in two projects, a chip for each; a worktree with no chat keeps its row', () => {
    const { group } = jobs(two);
    expect(tree(group.mine)).toEqual(['job', 'loose']);
    expect(group.mine[0]!.worksIn).toEqual(['api', 'web']);
  });

  it('a chat that isn’t in the list, or an older factory that names none, leaves the worktree its row', () => {
    expect(tree(jobs([item('worktree', 'w', 'api', 'gone')]).group.mine)).toEqual(['w']);
    expect(tree(jobs([item('chat', 'job'), item('worktree', 'w', 'api')]).group.mine)).toEqual(['job', 'w']);
  });

  it('an older factory’s own screen says whose a worktree is', () => {
    const snapshot = { ...src.snapshot, projects: [{ id: 'p', name: 'api', workspaces: [{ id: 'w', name: 'w', kind: 'worktree' as const, chat: 'job', under: 'job' }] }] } as unknown as typeof src.snapshot;
    expect(tree(jobs([item('chat', 'job'), item('worktree', 'w', 'api')], snapshot).group.mine)).toEqual(['job']);
  });

  it('another member’s job is one row too', () => {
    const theirs = (it: FactoryView['items'][number]) => ({ ...it, owned: { ...own, owner: MIA } });
    const { group } = jobs([theirs(item('chat', 'job')), theirs(item('worktree', 'w-api', 'api', 'job')), item('worktree', 'loose', 'api')]);
    expect(tree(group.others)).toEqual(['job']);
    expect(tree(group.mine)).toEqual(['loose']);
  });

  it('rows that name each other in a circle each keep their own', () => {
    expect(tree(jobs([item('worktree', 'a', 'api', 'b'), item('worktree', 'b', 'api', 'a')]).group.mine)).toEqual(['a', 'b']);
  });
});

