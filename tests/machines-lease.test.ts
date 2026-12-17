import { describe, expect, it } from 'vitest';
import { generateIdentity } from '../src/net/crypto.js';
import { type Lease, type LeaseBoard, type LeaseHost, LeaseKeeper, RENEW_MS, TAKEOVER_MS } from '../src/machines/lease.js';

/** The lease (BLG-799, BLG-1440): renewed by whichever install is you; another takes over within about a minute of silence; never two at once. */

const me = generateIdentity();
const MAC = 'aaaaaaaaaaaaaaaa';
const MINI = 'bbbbbbbbbbbbbbbb';
const MIN = 60_000;
const SEC = 1_000;

function memoryBoard(): LeaseBoard & { lease?: Lease; reads: number } {
  const board = {
    lease: undefined as Lease | undefined,
    reads: 0,
    read: async () => {
      board.reads++;
      return board.lease;
    },
    write: async (_: unknown, lease: Omit<Lease, 'seq'>, seq: number) => {
      if (board.lease && seq <= board.lease.seq) throw new Error('older seq');
      board.lease = { ...lease, seq };
    },
  };
  return board;
}

function setup(state: { holding: boolean; at?: string; standingIn?: { id: string; name: string }; canStandIn?: boolean; involved?: boolean; reclaims?: boolean; delayMs?: number }) {
  let now = 1_700_000_000_000;
  const calls: string[] = [];
  const host: LeaseHost = {
    involved: () => state.involved ?? true,
    holding: () => state.holding,
    standingIn: () => state.standingIn,
    at: () => state.at,
    leaseIdentity: () => me,
    canStandIn: () => state.canStandIn ?? true,
    standIn: async () => {
      calls.push('standIn');
      state.holding = true;
      state.at = undefined;
    },
    standDown: async (h) => {
      calls.push(`standDown:${h.name}`);
      state.holding = false;
      state.at = h.id;
    },
    handBack: async () => void calls.push('handBack'),
    refreshStandby: async () => (calls.push('replica'), true),
    whileHolding: () => void calls.push('feed'),
    reclaims: () => state.reclaims ?? false,
    reclaim: async (at) => {
      calls.push(`reclaim:${at}`);
      state.holding = true;
      state.at = undefined;
    },
    takeoverDelayMs: () => state.delayMs ?? 0,
  };
  const board = memoryBoard();
  const heard = new Map<string, number>();
  let answers = false;
  const keeper = new LeaseKeeper({ host, board, self: () => ({ id: MAC, name: 'MacBook' }), heard: (id) => heard.get(id), reachable: async () => answers, now: () => now });
  return {
    keeper,
    board,
    calls,
    heard,
    state,
    advance: (ms: number) => (now += ms),
    now: () => now,
    answers: (yes: boolean) => void (answers = yes),
  };
}

describe('the lease', () => {
  it('whoever is you renews it every round', async () => {
    const t = setup({ holding: true });
    await t.keeper.tick();
    expect(t.board.lease).toMatchObject({ holder: MAC, name: 'MacBook', seq: 1 });
    t.advance(RENEW_MS);
    await t.keeper.tick();
    expect(t.board.lease).toMatchObject({ holder: MAC, seq: 2, at: t.now() });
    // Each round it is you, the computers allowed to stand in are fed.
    expect(t.calls).toEqual(['feed', 'feed']);
  });

  it('a holder that finds a newer you elsewhere stops at once: never two of you', async () => {
    const t = setup({ holding: true });
    t.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: t.now(), seq: 7 };
    await t.keeper.tick();
    expect(t.calls).toEqual(['standDown:Mac mini']);
    expect(t.board.lease.holder).toBe(MINI);
  });

  it('a holder that slept finds who took over on its first round, and stops: never two of you', async () => {
    const t = setup({ holding: true });
    await t.keeper.tick();
    // It sleeps; the Mac mini takes over and renews while it's away.
    t.advance(10 * MIN);
    t.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: t.now(), seq: 9 };
    await t.keeper.tick();
    expect(t.calls).toEqual(['feed', 'standDown:Mac mini']);
    expect(t.board.lease.holder).toBe(MINI);
  });

  it('while your Always On answers, this Mac only keeps its replica fresh', async () => {
    const t = setup({ holding: false, at: MINI });
    t.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: t.now(), seq: 3 };
    t.heard.set(MINI, t.now());
    await t.keeper.tick();
    expect(t.calls).toEqual(['replica']);
    // Not again before ten minutes.
    t.advance(MIN);
    t.heard.set(MINI, t.now());
    await t.keeper.tick();
    expect(t.calls).toEqual(['replica']);
  });

  it('takes over within about a minute once the holder sleeps, then holds the lease itself', async () => {
    const t = setup({ holding: false, at: MINI });
    t.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: t.now(), seq: 3 };
    t.heard.set(MINI, t.now());
    await t.keeper.tick();
    // The holder sleeps: its lease stops moving. One round short of the wait: still waiting.
    t.advance(TAKEOVER_MS - RENEW_MS);
    await t.keeper.tick();
    expect(t.calls).not.toContain('standIn');
    t.advance(RENEW_MS);
    await t.keeper.tick();
    expect(t.calls).toContain('standIn');
    expect(t.board.lease).toMatchObject({ holder: MAC, seq: 4 });
    expect(TAKEOVER_MS + RENEW_MS).toBeLessThanOrEqual(MIN);
  });

  it('never takes over from a lease that keeps moving, however far behind the holder’s clock is', async () => {
    const t = setup({ holding: false, at: MINI });
    // The Mac mini's clock is 5 minutes behind: by its own times the lease looks old, but it moves every round.
    for (let seq = 3; seq < 12; seq++) {
      t.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: t.now() - 5 * MIN, seq };
      await t.keeper.tick();
      t.advance(RENEW_MS);
    }
    expect(t.calls).toEqual([]);
  });

  it('never stands in while the lease is still renewed, or when one last try reaches it', async () => {
    const t = setup({ holding: false, at: MINI });
    t.advance(TAKEOVER_MS + MIN);
    t.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: t.now() - 10 * SEC, seq: 3 };
    await t.keeper.tick();
    expect(t.calls).toEqual([]);
    t.advance(TAKEOVER_MS);
    t.answers(true);
    await t.keeper.tick();
    expect(t.calls).toEqual([]);
  });

  it('a computer without the app waits for every app of yours before it is you', async () => {
    const t = setup({ holding: false, at: MINI, delayMs: 4 * RENEW_MS });
    t.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: t.now(), seq: 3 };
    await t.keeper.tick();
    t.advance(TAKEOVER_MS + RENEW_MS);
    await t.keeper.tick();
    expect(t.calls).toEqual([]);
    t.advance(3 * RENEW_MS);
    await t.keeper.tick();
    expect(t.calls).toEqual(['standIn']);
  });

  it('an app of yours that is awake takes you back from a computer without the app, as soon as it answers', async () => {
    const t = setup({ holding: false, at: MINI, reclaims: true });
    t.board.lease = { v: 1, holder: MINI, name: 'build box', at: t.now(), seq: 3 };
    await t.keeper.tick();
    expect(t.calls).toEqual([]);
    t.answers(true);
    await t.keeper.tick();
    expect(t.calls).toEqual([`reclaim:${MINI}`]);
  });

  it('with the DHT out of reach, the wait unheard since this Mac opened is enough', async () => {
    const t = setup({ holding: false, at: MINI });
    t.board.read = async () => undefined;
    await t.keeper.tick();
    expect(t.calls).toEqual([]);
    t.advance(TAKEOVER_MS);
    await t.keeper.tick();
    expect(t.calls).toEqual(['standIn']);
  });

  it('a stand-in from before the update still hands back as soon as your Always On answers', async () => {
    const t = setup({ holding: true, standingIn: { id: MINI, name: 'Mac mini' } });
    await t.keeper.tick();
    expect(t.calls).toEqual(['feed']);
    t.answers(true);
    await t.keeper.tick();
    expect(t.calls).toEqual(['feed', 'feed', 'handBack']);
  });

  it('an install that was your Always On asks first when it starts, and waits while another one is you', async () => {
    const t = setup({ holding: true });
    t.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: t.now(), seq: 2 };
    expect(await t.keeper.mayRun()).toMatch(/Mac mini is you on the network right now/);
    expect(t.calls).toEqual(['standDown:Mac mini']);
    // Its own lease, or one written long ago: it may run.
    const u = setup({ holding: true });
    u.board.lease = { v: 1, holder: MINI, name: 'Mac mini', at: u.now() - 11 * MIN, seq: 2 };
    expect(await u.keeper.mayRun()).toBeUndefined();
  });

  it('installs that never had an Always On never touch the lease (no DHT asked)', async () => {
    const t = setup({ holding: true, involved: false });
    expect(await t.keeper.mayRun()).toBeUndefined();
    await t.keeper.tick();
    expect(t.board.reads).toBe(0);
    expect(t.board.lease).toBeUndefined();
  });
});

describe('the lease on the DHT', () => {
  it('is written and read under your identity’s key, newest first, and nobody else’s key reads it', async () => {
    const { default: createTestnet } = await import('hyperdht/testnet.js');
    const { dhtLeaseBoard } = await import('../src/machines/lease.js');
    const testnet = await createTestnet(3);
    try {
      const writer = dhtLeaseBoard(async () => testnet.nodes[0]!);
      const reader = dhtLeaseBoard(async () => testnet.nodes[2]!);
      await writer.write(me, { v: 1, holder: MINI, name: 'Mac mini', at: 1 }, 1);
      await writer.write(me, { v: 1, holder: MAC, name: 'MacBook', at: 2 }, 2);
      expect(await reader.read(me)).toEqual({ v: 1, holder: MAC, name: 'MacBook', at: 2, seq: 2 });
      expect(await reader.read(generateIdentity())).toBeUndefined();
    } finally {
      await testnet.destroy();
    }
  }, 30_000);
});
