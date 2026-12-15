import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { generateIdentity } from '../../src/net/crypto.js';
import { type NetworkService, attachNetwork, startNetwork } from '../../src/core/network.js';
import { attachFriendAsks } from '../../src/core/friend-asks.js';
import { Store, initialState } from '../../src/core/store.js';
import type { Session } from '../../src/core/session.js';
import type { NoticeEvent } from '../../src/core/notify.js';
import { HANDLERS } from '../../src/ipc/handlers.js';
import { parseArgs } from '../../src/ipc/api.js';
import type { PeerInfo } from '../../src/protocol.js';
import { needsYou } from '../../src/companion/views.js';
import { FIND_MAX, fold, matchFriends, mergeFound, nameMatches } from '../../src/net/mesh/friend-asks.js';
import { FAST, settle } from './helpers.js';

/** Friend requests over the network (BLG-1040, BLG-1041, BLG-1042): channels, friends of friends, and Not Now said back. */

describe('finding friends of friends, on fixed lists', () => {
  const people = (names: string[]) => names.map((name, i) => ({ peerId: String(i).repeat(32).slice(0, 32), name }));

  it('matches a word of the name from its start, any case or accent, and only with two letters or more', () => {
    expect(fold('  Zoë ')).toBe('zoe');
    expect(nameMatches('Zoë Park', 'zo')).toBe(true);
    expect(nameMatches('Zoë Park', 'PA')).toBe(true);
    expect(nameMatches('Zoë Park', 'ark')).toBe(false);
    expect(nameMatches('Zoë Park', 'z')).toBe(false);
    expect(nameMatches('mia_k', 'k')).toBe(false);
  });

  it('names only friends who may be found, never the one asking, a few at most', () => {
    const list = people(['Ann', 'Anna', 'Annie', 'Bob']);
    const [ann, anna] = list;
    expect(matchFriends(list, 'an', { asker: ann!.peerId, findable: (id) => id !== anna!.peerId }).map((p) => p.name)).toEqual(['Annie']);
    const many = people(Array.from({ length: 20 }, (_, i) => `Sam ${String(i).padStart(2, '0')}`)).map((p, i) => ({ ...p, peerId: `${String(i).padStart(2, '0')}`.repeat(16) }));
    expect(matchFriends(many, 'sam', { asker: 'x'.repeat(32), findable: () => true })).toHaveLength(FIND_MAX);
    expect(matchFriends(many, 's', { asker: 'x'.repeat(32), findable: () => true })).toEqual([]);
  });

  it('merges answers: a person once, with every friend who knows them, and never you or a friend', () => {
    const cat = { peerId: 'c'.repeat(32), name: 'cat' };
    const dan = { peerId: 'd'.repeat(32), name: 'dan' };
    const me = { peerId: 'm'.repeat(32), name: 'me' };
    const found = mergeFound(
      [
        { via: { peerId: 'a'.repeat(32), name: 'ann' }, people: [cat, dan, me] },
        { via: { peerId: 'b'.repeat(32), name: 'bob' }, people: [cat] },
      ],
      (id) => id === me.peerId || id === dan.peerId,
    );
    expect(found).toEqual([{ ...cat, via: [{ peerId: 'a'.repeat(32), name: 'ann' }, { peerId: 'b'.repeat(32), name: 'bob' }] }]);
  });
});

let testnet: Testnet;
const services: NetworkService[] = [];
const detach: Array<() => void> = [];
beforeAll(async () => {
  testnet = await createTestnet(3, { host: '127.0.0.1' });
}, 30_000);
afterEach(async () => {
  for (const d of detach.splice(0)) d();
  for (const s of services.splice(0)) await s.stop();
});
afterAll(async () => {
  await testnet?.destroy();
});

interface Mac {
  readonly name: string;
  readonly store: Store;
  readonly service: NetworkService;
  readonly session: Session;
  readonly peerId: string;
  readonly notices: NoticeEvent[];
}

/** A daemon's worth of network, with friend requests over it; nobody in a room. */
async function mac(name: string, again?: { identity: ReturnType<typeof generateIdentity>; dir: string }): Promise<Mac & { identity: ReturnType<typeof generateIdentity>; dir: string }> {
  const store = new Store(initialState('room'));
  const identity = again?.identity ?? generateIdentity();
  const dir = again?.dir ?? mkdtempSync(path.join(os.tmpdir(), `beluga-ask-${name}-`));
  const service = await startNetwork({ store, identity, name, dir, bootstrap: testnet.bootstrap, host: '127.0.0.1', timing: FAST });
  services.push(service);
  const notices: NoticeEvent[] = [];
  const session = { store, notify: (e: NoticeEvent) => notices.push(e), send: () => false } as unknown as Session;
  attachNetwork(session, service);
  detach.push(attachFriendAsks({ store, notify: (e) => notices.push(e) }, service.mesh));
  store.dispatch({ type: 'welcome', self: { peerId: service.mesh.peerId, name, agent: false, shares: [] } as PeerInfo });
  return { name, store, service, session, peerId: service.mesh.peerId, notices, identity, dir };
}

const call = async (m: Mac, method: keyof typeof HANDLERS, ...args: unknown[]): Promise<unknown> => {
  const parsed = parseArgs(method, args) as unknown[];
  return (HANDLERS[method] as (s: Session, ...a: unknown[]) => unknown)(m.session, ...parsed);
};

const friends = (a: Mac, b: Mac): boolean => a.service.mesh.isFriend(b.peerId);

async function befriend(a: Mac, b: Mac): Promise<void> {
  const invite = await a.service.mesh.createInvite();
  await b.service.mesh.accept(invite.link);
  await settle(() => friends(a, b) && friends(b, a) && a.service.mesh.isLinked(b.peerId));
}

/** Ann's channel with Bob and Cat, who aren't friends: linked through it. */
async function channel(ann: Mac, ...others: Mac[]): Promise<string> {
  for (const o of others) await befriend(ann, o);
  const id = ann.service.mesh.createGroup('ann’s channel', others.map((o) => o.peerId)).id;
  await settle(() => others.every((o) => o.service.mesh.summary().groups.some((g) => g.id === id && g.active)));
  await settle(() => others.every((o) => others.every((x) => x === o || o.service.mesh.isLinked(x.peerId))));
  return id;
}

const offer = (m: Mac, peerId: string, dir: 'in' | 'out') => m.store.getState().network.offers?.find((o) => o.peerId === peerId && o.dir === dir);

describe('asking someone you share a channel with (BLG-1041)', () => {
  it('reaches them as something that needs them; Not Now ends your Asked; asking again and Accept makes you friends', async () => {
    const [ann, bob, cat] = await Promise.all([mac('ann'), mac('bob'), mac('cat')]);
    await channel(ann, bob, cat);
    expect(await call(bob, 'network.friends.ask', cat.peerId)).toEqual({ name: 'cat' });
    expect(offer(bob, cat.peerId, 'out')).toBeTruthy();
    await settle(() => offer(cat, bob.peerId, 'in'));
    expect(cat.notices).toEqual([expect.objectContaining({ kind: 'needsYou', title: 'bob wants to add you as a friend', need: `friend:${bob.peerId}` })]);
    // The phone has it too, with Accept and Not now.
    expect(needsYou(cat.store.getState()).find((n) => n.id === `friend:${bob.peerId}`)?.actions.map((a) => a.label)).toEqual(['Accept', 'Not now']);

    await call(cat, 'network.friends.answerOffer', bob.peerId, false);
    await settle(() => !offer(bob, cat.peerId, 'out'));
    expect(friends(bob, cat)).toBe(false);

    await call(bob, 'network.friends.ask', cat.peerId);
    await settle(() => offer(cat, bob.peerId, 'in'));
    expect(await call(cat, 'network.friends.answerOffer', bob.peerId, true)).toMatchObject({ kind: 'friend', peerId: bob.peerId });
    await settle(() => friends(bob, cat) && friends(cat, bob));
    await expect(call(bob, 'network.friends.ask', cat.peerId)).rejects.toThrow(/already your friend/);
  }, 90_000);

  it('waits for someone offline, and reaches them the next time you’re both online (BLG-1080)', async () => {
    const [ann, bob, cat] = await Promise.all([mac('ann'), mac('bob'), mac('cat')]);
    await channel(ann, bob, cat);
    await cat.service.stop();
    services.splice(services.indexOf(cat.service), 1);
    await settle(() => !bob.service.mesh.isLinked(cat.peerId));

    expect(await call(bob, 'network.friends.ask', cat.peerId)).toEqual({ name: 'cat', waiting: true });
    expect(offer(bob, cat.peerId, 'out')).toMatchObject({ waiting: true });

    const back = await mac('cat', cat);
    await settle(() => offer(back, bob.peerId, 'in'));
    expect(back.notices).toEqual([expect.objectContaining({ kind: 'needsYou', title: 'bob wants to add you as a friend' })]);
    // Sent: Asked now lasts as long as its invitation, and nothing waits any more.
    await settle(() => offer(bob, cat.peerId, 'out') && !offer(bob, cat.peerId, 'out')?.waiting);
    expect(bob.service.mesh.asks.pending()).toEqual([]);
    expect(await call(back, 'network.friends.answerOffer', bob.peerId, true)).toMatchObject({ kind: 'friend', peerId: bob.peerId });
    await settle(() => friends(bob, back) && friends(back, bob));
  }, 120_000);
});

describe('a friend who removed you asks again (BLG-1040)', () => {
  it('is answered at once: you were still friends here, and now you are both ways again', async () => {
    const [ann, bob, cat] = await Promise.all([mac('ann'), mac('bob'), mac('cat')]);
    await channel(ann, bob, cat);
    await befriend(bob, cat);
    // Bob removed Cat: Cat still counts Bob as a friend (removing is one-sided).
    bob.service.mesh.removeFriend(cat.peerId);
    expect(friends(cat, bob)).toBe(true);
    await settle(() => !bob.store.getState().network.friends.some((f) => f.peerId === cat.peerId));
    await call(bob, 'network.friends.ask', cat.peerId);
    await settle(() => friends(bob, cat));
    // Nothing waited on Cat: no request shown, nobody told.
    expect(offer(cat, bob.peerId, 'in')).toBeUndefined();
    expect(cat.notices).toEqual([]);
    await settle(() => !offer(bob, cat.peerId, 'out'));
  }, 90_000);
});

describe('friends of friends (BLG-1042)', () => {
  it('finds them by name through a mutual friend, who passes the request on; they see whom it came through', async () => {
    const [ann, bob, cat] = await Promise.all([mac('ann'), mac('bob'), mac('cat')]);
    await befriend(ann, bob);
    await befriend(ann, cat);
    // Bob and Cat know nothing of each other: only Ann knows both.
    await settle(() => ann.service.mesh.belugaOf(cat.peerId)?.can.includes('friend.findable') && bob.service.mesh.belugaOf(ann.peerId)?.can.includes('friend.search'));
    const found = (await call(bob, 'network.friends.search', 'ca')) as Array<{ peerId: string; name: string; via: Array<{ peerId: string }> }>;
    expect(found).toEqual([{ peerId: cat.peerId, name: 'cat', via: [{ peerId: ann.peerId, name: 'ann' }] }]);
    // Ann herself is a friend already: never found.
    expect(await call(bob, 'network.friends.search', 'an')).toEqual([]);

    expect(await call(bob, 'network.friends.askThrough', cat.peerId, ann.peerId, 'cat')).toEqual({ name: 'cat' });
    expect(offer(bob, cat.peerId, 'out')).toMatchObject({ through: 'a friend of ann' });
    await settle(() => offer(cat, bob.peerId, 'in'));
    expect(offer(cat, bob.peerId, 'in')).toMatchObject({ name: 'bob', through: 'a friend of ann' });
    expect(cat.notices).toEqual([expect.objectContaining({ kind: 'needsYou', title: 'bob, a friend of ann, wants to add you as a friend' })]);
    expect(needsYou(cat.store.getState()).find((n) => n.id === `friend:${bob.peerId}`)?.title).toBe('bob, a friend of ann, wants to add you as a friend');

    // Not Now goes back the way it came.
    await call(cat, 'network.friends.answerOffer', bob.peerId, false);
    await settle(() => !offer(bob, cat.peerId, 'out'));

    await call(bob, 'network.friends.askThrough', cat.peerId, ann.peerId, 'cat');
    await settle(() => offer(cat, bob.peerId, 'in'));
    await call(cat, 'network.friends.answerOffer', bob.peerId, true);
    await settle(() => friends(bob, cat) && friends(cat, bob));
  }, 90_000);

  it('finds nobody who said they may not be found, and nothing through a friend who doesn’t answer searches', async () => {
    const [ann, bob, cat] = await Promise.all([mac('ann'), mac('bob'), mac('cat')]);
    await befriend(ann, bob);
    await befriend(ann, cat);
    cat.store.dispatch({ type: 'prefs', prefs: { findable: false } });
    await settle(() => ann.service.mesh.belugaOf(cat.peerId) && !ann.service.mesh.belugaOf(cat.peerId)?.can.includes('friend.findable'));
    expect(await call(bob, 'network.friends.search', 'cat')).toEqual([]);
    // Asked anyway (an old search): Ann's Mac doesn't pass it on. A search after it on the same
    // link is answered after it, so by then Ann has had it (and Cat would have, from her).
    await call(bob, 'network.friends.askThrough', cat.peerId, ann.peerId, 'cat');
    expect(await call(bob, 'network.friends.search', 'cat')).toEqual([]);
    expect(offer(cat, bob.peerId, 'in')).toBeUndefined();

    ann.store.dispatch({ type: 'prefs', prefs: { friendSearch: false } });
    await settle(() => !bob.service.mesh.belugaOf(ann.peerId)?.can.includes('friend.search'));
    expect(await call(bob, 'network.friends.search', 'cat')).toEqual([]);
  }, 90_000);
});
