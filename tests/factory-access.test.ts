import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DomainState } from '../src/core/store.js';
import { AccessBook, NOT_HERE, NOT_YOURS, actionForMember, memberRefuses, messageHidden, stateForMember } from '../src/factory/access.js';
import { MEMBER_REFUSED } from '../src/factory/member-coverage.js';
import { NOT_A_SHARED_FOLDER } from '../src/factory/file-access.js';
import type { FactoryView } from '../src/shared/factory.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * Open, Claimed and Private on a factory (BLG-1523): each chat or worktree has its owner (the member
 * who asked for it); only its owner, whom they let in, or an admin changes it; a private one reaches
 * no other member; a knock the owner allows lets them in.
 */

const ALICE = 'aliceAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BOB = 'bobBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const CAROL = 'carolCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const WA = 'wt-aaaaaaaa-aaa';
const WB = 'wt-bbbbbbbb-bbb';
const PLAN = 'plan-of-alice';

const ws = (id: string, owner: string, name: string) => ({ id, name, kind: 'chat', askedBy: { kind: 'member', id: owner, name } });
const stateWith = (...workspaces: ReturnType<typeof ws>[]): DomainState =>
  ({ projects: [{ id: 'p1', name: 'app', workspaces }], plans: { enabled: true, style: '', plans: [{ id: PLAN, home: `ws:${WA}` }] } }) as unknown as DomainState;

const dirs: string[] = [];
const book = (): AccessBook => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-access-'));
  dirs.push(d);
  return new AccessBook(path.join(d, 'access.json'));
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const check = (state: DomainState, b: AccessBook, peer: string, method: string, args: unknown[], admin = false) => memberRefuses(state, b, { method, args, peer, admin });

describe('who may do what on a factory', () => {
  it('a member can’t stop or archive another member’s item; its owner and an admin can', () => {
    const state = stateWith(ws(WA, ALICE, 'Alice’s chat'), ws(WB, BOB, 'Bob’s chat'));
    const b = book();
    expect(check(state, b, BOB, 'workspaces.archive', [WA])).toBe(NOT_YOURS);
    expect(check(state, b, BOB, 'session.stopAgent', [`ws:${WA}`])).toBe(NOT_YOURS);
    expect(check(state, b, BOB, 'host.stopRun', [`ws:${WA}`])).toBe(NOT_YOURS);
    expect(check(state, b, ALICE, 'workspaces.archive', [WA])).toBeUndefined();
    expect(check(state, b, BOB, 'workspaces.archive', [WB])).toBeUndefined();
    expect(check(state, b, CAROL, 'workspaces.archive', [WA], true)).toBeUndefined();
    // Open: any member may post to it and read it.
    expect(check(state, b, BOB, 'session.submit', [`ws:${WA}`, 'hello'])).toBeUndefined();
    // Admins only, and never through a factory.
    expect(check(state, b, BOB, 'session.setPrefs', [{}])).toMatch(/admin/);
    expect(check(state, b, BOB, 'session.setPrefs', [{}], true)).toBeUndefined();
    expect(check(state, b, BOB, 'machines.pair.start', [])).toBe(MEMBER_REFUSED);
    // Only the owner changes its access.
    expect(() => b.set(state, BOB, false, { kind: 'chat', id: WA }, 'open')).toThrow(/owner/);
  });

  it('a chat’s own id (chat-…) is checked as a worktree’s is (BLG-1653)', () => {
    const CHAT = 'chat-1a2b3c4d';
    const state = stateWith(ws(CHAT, ALICE, 'Alice’s notes'));
    const b = book();
    b.set(state, ALICE, false, { kind: 'chat', id: CHAT }, 'claimed');
    expect(check(state, b, BOB, 'session.submit', [`let me in`, { channel: `ws:${CHAT}` }])).toBe(NOT_YOURS);
    expect(check(state, b, BOB, 'workspaces.remove', [CHAT])).toBe(NOT_YOURS);
    expect(check(state, b, ALICE, 'session.submit', ['mine', { channel: `ws:${CHAT}` }])).toBeUndefined();
    // Who may see it may take a copy (BLG-1768), and nothing that changes it.
    expect(check(state, b, BOB, 'workspaces.copyPack', [CHAT])).toBeUndefined();
    expect(check(state, b, BOB, 'workspaces.movePack', [CHAT, { to: 'x' }])).toBe(NOT_YOURS);
    b.set(state, ALICE, false, { kind: 'chat', id: CHAT }, 'private');
    expect(check(state, b, BOB, 'workspaces.archive', [CHAT])).toBe(NOT_HERE);
    expect(check(state, b, BOB, 'workspaces.copyPack', [CHAT])).toBe(NOT_HERE);
  });

  it('a member’s phone reads and sends in a chat as their Mac app does (BLG-1685)', () => {
    const state = stateWith(ws(WA, ALICE, 'Alice’s chat'), ws(WB, BOB, 'Bob’s chat'));
    const b = book();
    const send = (id: string) => [{ target: { topic: `conv:ws:${id}` }, text: 'run the tests' }];
    // Open: any member sends and reads more; a new chat in a project names no item.
    expect(check(state, b, BOB, 'companion.ask', send(WA))).toBeUndefined();
    expect(check(state, b, BOB, 'companion.older', [`conv:ws:${WA}`, 40])).toBeUndefined();
    expect(check(state, b, BOB, 'companion.ask', [{ target: { project: 'p1' }, text: 'hi' }])).toBeUndefined();
    // Claimed: only its owner (and whom they let in) sends; private: not even seen.
    b.set(state, ALICE, false, { kind: 'chat', id: WA }, 'claimed');
    expect(check(state, b, BOB, 'companion.ask', send(WA))).toBe(NOT_YOURS);
    expect(check(state, b, ALICE, 'companion.ask', send(WA))).toBeUndefined();
    b.set(state, ALICE, false, { kind: 'chat', id: WA }, 'private');
    expect(check(state, b, BOB, 'companion.older', [`conv:ws:${WA}`, 40])).toBe(NOT_HERE);
  });

  it('a private item is in no other member’s snapshot or actions, nor can they reach it', () => {
    const state = stateWith(ws(WA, ALICE, 'Alice’s chat'), ws(WB, BOB, 'Bob’s chat'));
    const b = book();
    b.set(state, ALICE, false, { kind: 'chat', id: WA }, 'private');
    const hidden = b.hiddenFrom(state, BOB);
    expect([...hidden].sort()).toEqual([PLAN, WA].sort());
    expect(b.hiddenFrom(state, ALICE).size).toBe(0);

    const seen = stateForMember(state, hidden);
    expect(seen.projects[0]!.workspaces.map((w) => w.id)).toEqual([WB]);
    expect((seen as unknown as { plans: { plans: unknown[] } }).plans.plans).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain(WA);
    // Everything else in the state too, whatever it's called: keyed by it, about it, or only a mention.
    const secret = { ...ws(WA, ALICE, 'Secret deal'), kind: 'worktree', path: '/srv/wt/secret' };
    const full = {
      ...stateWith(secret as never, { ...ws(WB, BOB, 'Bob’s chat'), path: '/srv/wt/secret-two' } as never),
      disk: { [WA]: 1, [WB]: 2 },
      prs: { [WA]: { title: 'Secret PR' } },
      log: [{ id: '1', channel: `ws:${WA}`, text: 'Secret line' }, { id: '2', channel: 'room', text: `see /srv/wt/secret/a.ts and ws:${WA}` }],
      claudeCode: { sessions: [{ id: 's', cwd: '/srv/wt/secret', title: 'Secret session' }] },
      board: { issues: [{ id: 'i1', title: 'A task', worktrees: [WA, WB] }] },
      somethingNew: [{ workspaceId: WA, note: 'Secret note' }],
    } as unknown as DomainState;
    const theirs = stateForMember(full, hidden) as unknown as Record<string, unknown>;
    expect(JSON.stringify(theirs)).not.toMatch(/Secret|wt\/secret(?!-two)|wt-aaaaaaaa-aaa/);
    expect(theirs).toMatchObject({ disk: { [WB]: 2 }, prs: {}, log: [{ id: '2', text: 'see private/a.ts and ws:private' }], board: { issues: [{ id: 'i1', worktrees: [WB] }] } });
    expect((theirs.projects as Array<{ workspaces: unknown[] }>)[0]!.workspaces).toEqual([full.projects[0]!.workspaces[1]]);
    expect(messageHidden(full, 'Archived Secret deal', hidden)).toBe(true);
    expect(messageHidden(full, 'Archived something else', hidden)).toBe(false);
    // Actions: the projects without it; any other action naming it doesn't go.
    const projects = actionForMember(state, { type: 'projects', projects: state.projects } as never, hidden);
    expect(JSON.stringify(projects)).not.toContain(WA);
    expect(actionForMember(state, { type: 'system', text: `done in ws:${WA}`, id: 'x', ts: 1 } as never, hidden)).toBeUndefined();
    expect(actionForMember(state, { type: 'system', text: 'elsewhere', id: 'y', ts: 1 } as never, hidden)).toBeDefined();
    // Not even reading or posting.
    expect(check(state, b, BOB, 'session.submit', [`ws:${WA}`, 'hi'])).toBe(NOT_HERE);
    expect(check(state, b, BOB, 'inbox.read', [`ws:${WA}`])).toBe(NOT_HERE);
    // Whom Alice lets in sees it.
    b.set(state, ALICE, false, { kind: 'chat', id: WA }, 'private', [CAROL]);
    expect(b.hiddenFrom(state, CAROL).has(WA)).toBe(false);
  });

  it('after the owner allows a knock, that member can message a claimed item', () => {
    const state = stateWith(ws(WA, ALICE, 'Alice’s chat'));
    const b = book();
    b.claim(state, ALICE, false, { kind: 'chat', id: WA });
    // Claimed: Bob watches it, but can't post to it.
    expect(b.hiddenFrom(state, BOB).has(WA)).toBe(false);
    expect(check(state, b, BOB, 'session.submit', [`ws:${WA}`, 'may I?'])).toBe(NOT_YOURS);
    // Bob can't claim it from her, nor answer his own knock.
    expect(() => b.claim(state, BOB, false, { kind: 'chat', id: WA })).toThrow(/knock/);
    b.knock(state, BOB, 'Bob', { kind: 'chat', id: WA });
    expect(b.knocks(state, ALICE, false)).toEqual([{ item: { kind: 'chat', id: WA }, from: BOB, at: expect.any(Number) }]);
    expect(b.knocks(state, BOB, false)).toEqual([]);
    expect(() => b.answer(state, BOB, false, { kind: 'chat', id: WA }, BOB, true)).toThrow(/owner/);

    b.answer(state, ALICE, false, { kind: 'chat', id: WA }, BOB, true);
    expect(check(state, b, BOB, 'session.submit', [`ws:${WA}`, 'thanks'])).toBeUndefined();
    expect(b.knocks(state, ALICE, false)).toEqual([]);
    // Released: open to all again.
    b.release(state, ALICE, false, { kind: 'chat', id: WA });
    expect(check(state, b, CAROL, 'session.submit', [`ws:${WA}`, 'hi'])).toBeUndefined();
  });
});

const net = useFactoryNet();

describe('a chat’s worktree has its chat’s owner and access', () => {
  const JOB = 'chat-aaaaaaaa';
  const TREE = 'wt-cccccccc-ccc';
  const job = { ...ws(JOB, ALICE, 'Secret job') };
  const tree = { id: TREE, name: 'secret-tree', kind: 'worktree', chat: JOB, path: '/tmp/secret-tree' };
  const setUp = (chat: object | undefined = job) => {
    const state = stateWith(...([chat, tree].filter(Boolean) as ReturnType<typeof ws>[]));
    const b = book();
    b.find = (id) => state.projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
    return { state, b, wt: state.projects[0]!.workspaces.find((w) => w.id === TREE)! };
  };

  it('is the member’s who started the chat, not the factory’s', () => {
    const { state, b, wt } = setUp();
    expect(b.owned(wt)).toMatchObject({ owner: ALICE, access: 'open' });
    expect(check(state, b, ALICE, 'workspaces.archive', [TREE])).toBeUndefined();
    expect(check(state, b, BOB, 'workspaces.archive', [TREE])).toBe(NOT_YOURS);
  });

  it('a private chat hides its worktree too: from the state, from calls and from files', () => {
    const { state, b } = setUp();
    b.set(state, ALICE, false, { kind: 'chat', id: JOB }, 'private');
    const hidden = b.hiddenFrom(state, BOB);
    expect([...hidden].sort()).toEqual([JOB, TREE].sort());
    expect(JSON.stringify(stateForMember(state, hidden))).not.toMatch(/secret|chat-aaaaaaaa/i);
    expect(check(state, b, BOB, 'workspaces.open', [TREE])).toBe(NOT_HERE);
    expect(b.hiddenFrom(state, ALICE).size).toBe(0);
  });

  it('stays private when the chat is archived or deleted, and a change on the worktree is the chat’s', () => {
    const { state, b, wt } = setUp();
    b.set(state, ALICE, false, { kind: 'worktree', id: TREE }, 'private');
    expect(b.owned(job as never).access).toBe('private');
    b.find = () => ({ ...job, archived: true }) as never;
    expect(b.owned(wt).access).toBe('private');
    b.find = () => undefined;
    expect(b.owned({ ...wt, askedBy: { kind: 'member', id: ALICE, name: 'Alice' } })).toMatchObject({ owner: ALICE, access: 'private' });
  });
});

describe('a factory on a test network', () => {
  it('one account’s open chat shows live in the other’s app, with the first as owner; a private one doesn’t', async () => {
    const { box, alice, bob, screenA, screenB, fid } = await net.factoryWithTwo();
    // Each member's calls reach the factory as that member.
    const asAlice = ((await screenA.call('factory.list')) as FactoryView[])[0]!;
    const asBob = ((await screenB.call('factory.list')) as FactoryView[])[0]!;
    expect(asAlice.you.role).toBe('admin');
    expect(asBob.you.role).toBe('member');
    // Each is told their own peer id there (BLG-1625): the app's Mine goes by it.
    expect(asAlice.you.peerId).toBe(alice.identity.peerId);
    expect(asBob.you.peerId).toBe(bob.identity.peerId);

    // Alice's chat on the factory (made as her: the link's asker) shows live in Bob's app.
    const chat = { ...ws(WA, alice.identity.peerId, 'Alice'), name: 'Fix the login', path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false };
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [chat] }] } as never);
    const inBob = () => bob && screenB.store.getDomain().projects[0]?.workspaces.find((w) => w.id === WA);
    await waitFor(() => inBob() !== undefined, 10_000);
    expect(inBob()!.askedBy).toEqual({ kind: 'member', id: alice.identity.peerId, name: 'Alice' });
    const listed = ((await screenB.call('factory.list')) as FactoryView[])[0]!;
    expect(listed.items).toEqual([expect.objectContaining({ item: { kind: 'chat', id: WA }, title: 'Fix the login', owned: { owner: alice.identity.peerId, access: 'open', letIn: [] } })]);

    // Bob can't archive it.
    await expect(screenB.call('workspaces.archive', WA)).rejects.toThrow(/another member/);

    // Alice makes it private: it leaves Bob's app, and stays out as it changes.
    // The factory answers with it as it is now, so her app shows it at once (BLG-1630), not on its next view.
    await expect(screenA.call('factory.access.set', fid, { kind: 'chat', id: WA }, 'private')).resolves.toMatchObject({ owner: alice.identity.peerId, access: 'private' });
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [{ ...chat, name: 'Fix the login (2)' }] }] } as never);
    await waitFor(() => screenA.store.getDomain().projects[0]?.workspaces[0]?.name === 'Fix the login (2)', 10_000);
    await waitFor(() => inBob() === undefined, 10_000);
    expect(((await screenB.call('factory.list')) as FactoryView[])[0]!.items).toEqual([]);
    await expect(screenB.call('factory.knock', fid, { kind: 'chat', id: WA })).rejects.toThrow(/isn’t on this factory/);
  }, 120_000);
});

describe('files a member may see on a factory (BLG-1664)', () => {
  const at = (id: string, owner: string, name: string, folder: string) => ({ ...ws(id, owner, name), kind: 'worktree', path: folder });
  const state = {
    projects: [{ id: 'p1', name: 'app', root: '/srv/projects/app', workspaces: [at(WA, ALICE, 'alice-private', '/srv/wt/alice'), at(WB, BOB, 'bob-open', '/srv/wt/bob')] }],
  } as unknown as DomainState;
  const b = book();
  b.set(state, ALICE, false, { kind: 'worktree', id: WA }, 'private');

  it('can’t list or read a folder of someone else’s Private item; its owner and an admin can', () => {
    expect(check(state, b, BOB, 'files.listLocal', ['/srv/wt/alice'])).toBe(NOT_HERE);
    expect(check(state, b, BOB, 'files.listLocal', ['/srv/wt/alice/src'])).toBe(NOT_HERE);
    expect(check(state, b, BOB, 'files.read', ['/srv/wt/alice/.env'])).toBe(NOT_HERE);
    expect(check(state, b, ALICE, 'files.listLocal', ['/srv/wt/alice/src'])).toBeUndefined();
    expect(check(state, b, CAROL, 'files.listLocal', ['/srv/wt/alice'], true)).toBeUndefined();
  });

  it('lists Open items and the factory’s projects, never the rest of its disk', () => {
    expect(check(state, b, ALICE, 'files.listLocal', ['/srv/wt/bob'])).toBeUndefined();
    expect(check(state, b, BOB, 'files.listLocal', ['/srv/projects/app'])).toBeUndefined();
    expect(check(state, b, BOB, 'files.listLocal', ['/etc'])).toBe(NOT_A_SHARED_FOLDER);
    expect(check(state, b, BOB, 'files.searchNames', [{ root: '/home/factory' }])).toBe(NOT_A_SHARED_FOLDER);
    expect(check(state, b, BOB, 'files.listLocal', ['/srv/wt/../wt/alice'])).toBe(NOT_HERE);
    // Opening a file an agent named: what is there, then its bytes.
    expect(check(state, b, BOB, 'local.statFiles', [['/srv/wt/bob/.beluga/scratch/a.md']])).toBeUndefined();
    expect(check(state, b, BOB, 'machines.download.piece', ['/srv/wt/bob/.beluga/scratch/a.md', 0])).toBeUndefined();
    expect(check(state, b, BOB, 'machines.download.piece', ['/srv/wt/bob/.env', 0])).toMatch(/secret/);
    expect(check(state, b, BOB, 'local.statFiles', [['/srv/wt/alice/a.md']])).toBe(NOT_HERE);
    expect(check(state, b, BOB, 'local.statFiles', [['/etc/passwd']])).toBe(NOT_A_SHARED_FOLDER);
    expect(check(state, b, BOB, 'machines.download.piece', ['/srv/wt/bob/link/../notes', 0])).toBe(NOT_A_SHARED_FOLDER);
    expect(check(state, b, BOB, 'local.listDirs', ['~/.ssh'])).toBe(NOT_A_SHARED_FOLDER);
  });

  it('follows a link in an item to where it leads before it gives a file’s bytes', () => {
    const disk = mkdtempSync(path.join(os.tmpdir(), 'beluga-links-'));
    dirs.push(disk);
    const mine = path.join(disk, 'wt', 'bob');
    for (const d of [mine, path.join(disk, 'home')]) mkdirSync(d, { recursive: true });
    symlinkSync(path.join(disk, 'home'), path.join(mine, 'out'), 'junction');
    const real = { projects: [{ id: 'p1', name: 'app', root: path.join(disk, 'app'), workspaces: [at(WB, BOB, 'bob-open', mine)] }] } as unknown as DomainState;
    expect(check(real, b, BOB, 'machines.download.piece', [path.join(mine, 'a.md'), 0])).toBeUndefined();
    expect(check(real, b, BOB, 'machines.download.piece', [path.join(mine, 'out', 'a.md'), 0])).toBe(NOT_A_SHARED_FOLDER);
  });
});
