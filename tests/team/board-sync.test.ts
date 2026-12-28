import { afterEach, describe, expect, it } from 'vitest';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { merge, newer } from '../../src/core/team/crdt.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type PartsFor, type TeamMac, personOf, teamMac } from './helpers.js';

/** BLG-222: a team's board stays in step on every Mac: tasks, briefs, status, comments. */

let net: Crowd | undefined;
const macs: TeamMac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

/** Worktrees that count as live on a Mac (the rest are gone). */
const liveWs = new Set<string>();
const runWs = new Set<string>();
/** Tasks the brake held (BLG-942): only ever a loop, so none in any of these. */
const braked: string[] = [];
const withSync: PartsFor = ({ team, board, dir }) => [new TeamBoardSync(team, { board, live: (id) => liveWs.has(id), running: (id) => runWs.has(id), dir, onBrake: (id) => braked.push(id) })];

async function teamUp(a: TeamMac, pa: string, b: TeamMac, pb: string): Promise<void> {
  await settle(() => a.store.getState().team.offers.find((o) => o.peerId === b.id && o.projectId === pa) && b.store.getState().team.offers.find((o) => o.peerId === a.id && o.projectId === pb));
  a.team.answer(b.id, pa, true);
  await settle(() => b.store.getState().team.offers.find((o) => o.peerId === a.id && o.state === 'invited'));
  b.team.answer(a.id, pb, true);
  await settle(() => a.store.getState().team.teams[pa]?.mates.some((m) => m.peerId === b.id) && b.store.getState().team.teams[pb]?.mates.some((m) => m.peerId === a.id));
}

const issue = (m: TeamMac, id: string) => m.board.get(id);

describe('the CRDT', () => {
  it('settles conflicts the same whatever order they arrive in', () => {
    const x = { v: 'from ata', l: 5, a: 'a'.repeat(32) };
    const y = { v: 'from kay', l: 5, a: 'k'.repeat(32) };
    const z = { v: 'later', l: 6, a: 'a'.repeat(32) };
    expect(newer(y, x)).toBe(true);
    expect(newer(z, y)).toBe(true);
    const one = merge(merge(merge(undefined, { id: 't', fields: { title: x }, acts: [] }).task, { id: 't', fields: { title: y }, acts: [] }).task, { id: 't', fields: { title: z }, acts: [] }).task;
    const two = merge(merge(merge(undefined, { id: 't', fields: { title: z }, acts: [] }).task, { id: 't', fields: { title: x }, acts: [] }).task, { id: 't', fields: { title: y }, acts: [] }).task;
    expect(one.fields.title).toEqual(z);
    expect(two.fields.title).toEqual(z);
  });

  it('a line its author took back stays gone, whichever teammate passes it on again later', () => {
    const line = { id: 'a_x', at: 1, by: { kind: 'beluga' as const }, kind: 'status' as const, text: 'moved this to In Progress' };
    const had = merge(undefined, { id: 't', fields: {}, acts: [line] }).task;
    const taken = merge(had, { id: 't', fields: {}, acts: [], drop: ['a_x'] });
    expect(taken.dropped).toEqual(['a_x']);
    // The add still on its way through another Mac arrives after the drop: not new here.
    const late = merge(taken.task, { id: 't', fields: {}, acts: [line] });
    expect(late.added).toEqual([]);
    expect(late.task.acts).toEqual([]);
    // The drop again (another Mac passing it on): nothing to take back, so nothing to pass on.
    expect(merge(late.task, { id: 't', fields: {}, acts: [], drop: ['a_x'] }).dropped).toEqual([]);
    // A drop that came before the line: it never shows.
    const early = merge(merge(undefined, { id: 't', fields: {}, acts: [], drop: ['a_x'] }).task, { id: 't', fields: {}, acts: [line] });
    expect(early.added).toEqual([]);
  });
});

describe('a team board over the network', () => {
  it('shares what each had, then every kind of change both ways, with each board’s prefix and nothing local', async () => {
    net = await crowd();
    const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], withSync);
    const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'acme-api', repo: 'acme/api' }], withSync);
    macs.push(ata, kay);
    const a1 = ata.board.create({ projectId: 'pa', title: 'Rate limits', brief: { goal: 'Stop abuse' } }, personOf(ata));
    const a2 = ata.board.create({ projectId: 'pa', title: 'Docs' }, personOf(ata));
    const k1 = kay.board.create({ projectId: 'pk', title: 'Login bug', priority: 'urgent' }, personOf(kay));
    await befriend(ata.person, kay.person);
    await teamUp(ata, 'pa', kay, 'pk');

    // Everything either had is on both boards: same ids, and once a1 and k1's clash on number 1
    // settles (BLG-1059: a moment after they arrive), a key each.
    const keys = (m: TeamMac) => new Set(m.board.list().map((i) => i.key)).size;
    await settle(() => issue(kay, a1.id) && issue(kay, a2.id) && issue(ata, k1.id) && keys(ata) === 3 && keys(kay) === 3);
    expect(issue(kay, a1.id)).toMatchObject({ title: 'Rate limits', projectId: 'pk', brief: { goal: 'Stop abuse' } });
    expect(issue(ata, k1.id)).toMatchObject({ title: 'Login bug', priority: 'urgent', projectId: 'pa' });
    expect(issue(kay, a1.id)!.key.startsWith('ACM')).toBe(true);

    // Kay's edits reach ata, ata's reach kay.
    kay.board.update(a1.id, { title: 'Rate limits per key', status: 'in_progress', priority: 'high', labels: ['api'] }, personOf(kay));
    kay.board.editBrief(a1.id, 'acceptance', '- [ ] 429 after 100 calls', personOf(kay));
    kay.board.comment(a1.id, 'I can take this', personOf(kay));
    ata.board.update(k1.id, { status: 'in_review', estimate: 3, due: '2026-11-03' }, personOf(ata));
    const kid = ata.board.create({ projectId: 'pa', title: 'Sub-task', parent: k1.id }, personOf(ata));
    await settle(() => issue(ata, a1.id)?.activity.some((a) => a.body === 'I can take this') && issue(kay, kid.id));
    expect(issue(ata, a1.id)).toMatchObject({ title: 'Rate limits per key', status: 'in_progress', priority: 'high', labels: ['api'], brief: { goal: 'Stop abuse', acceptance: '- [ ] 429 after 100 calls' } });
    // The brief came with its history (Restore This works on it).
    expect(issue(ata, a1.id)!.revisions.at(-1)).toMatchObject({ section: 'acceptance', by: { kind: 'person', id: kay.id } });
    expect(issue(ata, a1.id)!.activity.find((a) => a.body === 'I can take this')?.by).toEqual(personOf(kay));
    await settle(() => issue(kay, k1.id)?.status === 'in_review');
    expect(issue(kay, k1.id)).toMatchObject({ estimate: 3, due: '2026-11-03' });
    expect(issue(kay, kid.id)?.parent).toBe(k1.id);

    // Worktrees stay local: ata starting one shows kay only "ata is working on this".
    liveWs.add('ws-ata-1');
    ata.board.linkWorktree(a2.id, 'ws-ata-1', { name: 'docs-pass', branch: 'beluga/docs' }, personOf(ata));
    await settle(() => kay.store.getState().team.working[a2.id]?.some((w) => w.peerId === ata.id));
    expect(issue(kay, a2.id)!.worktrees).toEqual([]);
    expect(issue(kay, a2.id)!.branch).toBeUndefined();
    expect(issue(kay, a2.id)!.activity.some((a) => a.kind === 'worktree' || a.text.includes('docs-pass'))).toBe(false);

    // Ata's Claude at work there: kay's card shows it moving, and still when it stops (BLG-278).
    const event = (e: 'started' | 'done') => ata.store.dispatch({ type: 'agent_event', owner: ata.id, requestId: 'r1', requester: ata.id, event: e, text: '', ts: 1, channel: 'ws:ws-ata-1' });
    runWs.add('ws-ata-1');
    event('started');
    await settle(() => kay.store.getState().team.working[a2.id]?.some((w) => w.peerId === ata.id && w.running));
    runWs.delete('ws-ata-1');
    event('done');
    await settle(() => kay.store.getState().team.working[a2.id]?.some((w) => w.peerId === ata.id && !w.running));

    // Deleting goes for everyone.
    ata.board.remove(a2.id);
    await settle(() => !issue(kay, a2.id));
  }, 90_000);

  it('back after a restart, only the tasks that changed are sent, not the whole board; an older Mac gets the whole copy once (BLG-1305)', async () => {
    net = await crowd();
    const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], withSync);
    const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'api', repo: 'acme/api' }], withSync);
    macs.push(ata, kay);
    const ids = Array.from({ length: 30 }, (_, n) => ata.board.create({ projectId: 'pa', title: `Task ${n}` }, personOf(ata)).id);
    await befriend(ata.person, kay.person);
    await teamUp(ata, 'pa', kay, 'pk');
    await settle(() => ids.every((id) => issue(kay, id)));
    await new Promise((r) => setTimeout(r, 500));

    // Every task each Mac sends from here.
    const sent: string[] = [];
    for (const m of [ata, kay]) {
      const send = m.team.send.bind(m.team);
      m.team.send = (to, msg, key) => {
        if (msg.k === 'ops') sent.push(...msg.tasks.map((t) => t.id));
        return send(to, msg, key);
      };
    }
    await kay.stop();
    await settle(() => ata.person.friend(kay.id)?.online === false);
    ata.board.update(ids[3]!, { title: 'Changed while kay was away' }, personOf(ata));
    await kay.start();
    await settle(() => issue(kay, ids[3]!)?.title === 'Changed while kay was away');
    await new Promise((r) => setTimeout(r, 1500));
    expect(new Set(sent)).toEqual(new Set([ids[3]]));

    // A teammate on an older Beluga (its digest says nothing of versions) gets the whole copy, and
    // not again while that one may still be on its way.
    sent.length = 0;
    const link = kay.team.allLinks().find((l) => l.peerId === ata.id)!;
    const older = { k: 'digest' as const, link: link.id, hash: '0'.repeat(64) };
    kay.team.courier.send(ata.id, older, { reliable: false });
    await settle(() => sent.length >= ids.length);
    kay.team.courier.send(ata.id, older, { reliable: false });
    await new Promise((r) => setTimeout(r, 1000));
    expect(sent).toHaveLength(ids.length);
  }, 90_000);

  it('a task has the same number on every Mac: clashes settle once, a private task makes way, and old keys still open it (BLG-1059)', async () => {
    net = await crowd();
    const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], withSync);
    const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'api', repo: 'acme/api' }], withSync);
    macs.push(ata, kay);
    // Before teaming up, each board counted on its own: API-1 and API-2 on both.
    const a1 = ata.board.create({ projectId: 'pa', title: 'Rate limits' }, personOf(ata));
    const a2 = ata.board.create({ projectId: 'pa', title: 'Docs' }, personOf(ata));
    // Kay's made a moment later (the older of two keeps the number).
    await new Promise((r) => setTimeout(r, 10));
    const k1 = kay.board.create({ projectId: 'pk', title: 'Login bug' }, personOf(kay));
    const kp = kay.board.create({ projectId: 'pk', title: 'My notes', private: true }, personOf(kay));
    expect([a1.number, a2.number, k1.number, kp.number]).toEqual([1, 2, 1, 2]);
    const k1Was = k1.key;
    await befriend(ata.person, kay.person);
    await teamUp(ata, 'pa', kay, 'pk');

    const shared = [a1.id, a2.id, k1.id];
    const agree = (): boolean => shared.every((id) => issue(ata, id) && issue(kay, id) && issue(ata, id)!.key === issue(kay, id)!.key);
    const unique = (m: TeamMac): boolean => new Set(m.board.list().map((i) => i.key)).size === m.board.list().length;
    await settle(() => agree() && unique(ata) && unique(kay));
    // The older tasks kept their numbers; Kay's newer one took a free one, the same on both Macs.
    expect(issue(kay, a1.id)!.key).toBe(a1.key);
    expect(issue(kay, a2.id)!.key).toBe(a2.key);
    expect(issue(ata, k1.id)!.number).toBeGreaterThan(2);
    // Kay's private task made way, and stays Kay's alone.
    expect(issue(kay, kp.id)!.number).not.toBe(2);
    expect(issue(ata, kp.id)).toBeUndefined();
    // Its old key is kept as an alias (it opens it wherever no task has that key now).
    expect(issue(kay, k1.id)!.aliases).toContain(k1Was);

    // Made from now on: the next number on both, whoever makes it.
    const k2 = kay.board.create({ projectId: 'pk', title: 'Made by kay' }, personOf(kay));
    await settle(() => issue(ata, k2.id));
    const a3 = ata.board.create({ projectId: 'pa', title: 'Made by ata' }, personOf(ata));
    await settle(() => issue(kay, a3.id));
    expect(issue(ata, k2.id)!.key).toBe(k2.key);
    expect(issue(kay, a3.id)!.key).toBe(a3.key);
    expect(a3.number).toBeGreaterThan(k2.number);
    expect(unique(ata) && unique(kay)).toBe(true);
  }, 90_000);

  it('private tasks stay home, sharing sends them, and making one private again takes it back (BLG-501)', async () => {
    net = await crowd();
    const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], withSync);
    const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'api', repo: 'acme/api' }], withSync);
    macs.push(ata, kay);
    const shared = ata.board.create({ projectId: 'pa', title: 'Shared' }, personOf(ata));
    const mine = ata.board.create({ projectId: 'pa', title: 'X launch thread', private: true }, personOf(ata));
    const kid = ata.board.create({ projectId: 'pa', title: 'Draft the hook', parent: mine.id }, personOf(ata));
    expect(kid.private).toBe(true);
    await befriend(ata.person, kay.person);
    await teamUp(ata, 'pa', kay, 'pk');
    await settle(() => issue(kay, shared.id));

    // Made after teaming up, changed: still never sent.
    const later = ata.board.create({ projectId: 'pa', title: 'Bio rewrite', private: true }, personOf(ata));
    ata.board.update(mine.id, { status: 'in_progress' }, personOf(ata));
    ata.board.comment(shared.id, 'marker', personOf(ata));
    await settle(() => issue(kay, shared.id)?.activity.some((a) => a.body === 'marker'));
    for (const t of [mine, kid, later]) expect(issue(kay, t.id)).toBeUndefined();

    // Share with Team: the task and its sub-tasks arrive as they are now.
    ata.board.setPrivate(mine.id, false, personOf(ata));
    await settle(() => issue(kay, mine.id) && issue(kay, kid.id));
    expect(issue(kay, mine.id)).toMatchObject({ title: 'X launch thread', status: 'in_progress' });
    expect(issue(kay, kid.id)?.parent).toBe(mine.id);
    expect(issue(kay, mine.id)!.private).toBeUndefined();

    // Kay edits it; then ata takes it back: gone from kay's board, ata's copy untouched by kay's later word.
    kay.board.update(mine.id, { priority: 'high' }, personOf(kay));
    await settle(() => issue(ata, mine.id)?.priority === 'high');
    ata.board.setPrivate(mine.id, true, personOf(ata));
    await settle(() => !issue(kay, mine.id) && !issue(kay, kid.id));
    expect(issue(ata, mine.id)).toMatchObject({ private: true, title: 'X launch thread', priority: 'high' });
    expect(issue(ata, kid.id)?.private).toBe(true);

    // Shared again: back on kay's board with what it had, and the newest of ata's changes.
    ata.board.update(mine.id, { title: 'X launch thread v2' }, personOf(ata));
    ata.board.setPrivate(mine.id, false, personOf(ata));
    await settle(() => issue(kay, mine.id)?.title === 'X launch thread v2' && issue(kay, kid.id));
    expect(issue(kay, mine.id)?.priority).toBe('high');
  }, 90_000);

  it('a teammate on an older Beluga sending one line’s add and drop over and over: the board here changes once, then stays still (BLG-951)', async () => {
    net = await crowd();
    const syncs = new Map<string, TeamBoardSync>();
    const keepSync: PartsFor = (m) => {
      const parts = withSync(m);
      syncs.set(m.name, parts[0] as TeamBoardSync);
      return parts;
    };
    const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], keepSync);
    const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'api', repo: 'acme/api' }], keepSync);
    macs.push(ata, kay);
    const t = ata.board.create({ projectId: 'pa', title: 'Confirm the old table is deleted' }, personOf(ata));
    await befriend(ata.person, kay.person);
    await teamUp(ata, 'pa', kay, 'pk');
    ata.board.comment(t.id, 'moved it back to Ready', personOf(ata));
    await settle(() => issue(kay, t.id)?.activity.some((a) => a.body === 'moved it back to Ready'));
    const line = issue(kay, t.id)!.activity.find((a) => a.body === 'moved it back to Ready')!;
    const link = kay.team.linksOf('pk').find((l) => l.peerId === ata.id)!;
    const sync = syncs.get('kay')!;

    // What 3.3.0 Macs passed round a team of four, about 17 times a second, all afternoon.
    const seen: string[] = [];
    const off = kay.store.onAction((a) => {
      if ((a.type === 'board_issue' && a.issue.id === t.id) || a.type === 'team_state') seen.push(a.type);
    });
    type Ops = Parameters<TeamBoardSync['receive']>[1];
    const add = { k: 'ops', link: link.id, tasks: [{ id: t.id, fields: {}, acts: [line] }] } as Ops;
    const drop = { k: 'ops', link: link.id, tasks: [{ id: t.id, fields: {}, acts: [], drop: [line.id] }] } as Ops;
    sync.receive(ata.id, drop);
    for (let n = 0; n < 200; n++) sync.receive(ata.id, n % 2 ? drop : add);
    off();

    // Taken off the board once; every later add and drop is already known here, and changes nothing.
    expect(issue(kay, t.id)!.activity.some((a) => a.id === line.id)).toBe(false);
    expect(seen.filter((s) => s === 'board_issue').length).toBeLessThanOrEqual(1);
    expect(seen.filter((s) => s === 'team_state').length).toBeLessThanOrEqual(1);
  }, 90_000);
});
