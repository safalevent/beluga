import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { type NetworkService } from '../../src/core/network.js';
import { Store } from '../../src/core/store.js';
import type { Session } from '../../src/core/session.js';
import type { NoticeEvent } from '../../src/core/notify.js';
import { FIND_MAX, matchFriends } from '../../src/net/mesh/friend-asks.js';

/** Friend requests over the network (BLG-1040, BLG-1041, BLG-1042): channels, friends of friends, and Not Now said back. */

describe('finding friends of friends, on fixed lists', () => {
  const people = (names: string[]) => names.map((name, i) => ({ peerId: String(i).repeat(32).slice(0, 32), name }));

  it('names only friends who may be found, never the one asking, a few at most', () => {
    const list = people(['Ann', 'Anna', 'Annie', 'Bob']);
    const [ann, anna] = list;
    expect(matchFriends(list, 'an', { asker: ann!.peerId, findable: (id) => id !== anna!.peerId }).map((p) => p.name)).toEqual(['Annie']);
    const many = people(Array.from({ length: 20 }, (_, i) => `Sam ${String(i).padStart(2, '0')}`)).map((p, i) => ({ ...p, peerId: `${String(i).padStart(2, '0')}`.repeat(16) }));
    expect(matchFriends(many, 'sam', { asker: 'x'.repeat(32), findable: () => true })).toHaveLength(FIND_MAX);
    expect(matchFriends(many, 's', { asker: 'x'.repeat(32), findable: () => true })).toEqual([]);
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
