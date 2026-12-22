import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type AskDeps, type AskFrame, FriendAsks } from '../../src/net/mesh/friend-asks.js';
import { WAIT_MS, WaitingAsks } from '../../src/net/mesh/waiting-asks.js';

/** Friend requests to someone in your channel who's offline (BLG-1080): they wait, and go once you're both online. */

const GIA = 'g'.repeat(32);
const ME = 'm'.repeat(32);
const file = (): string => path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-waiting-')), 'friend-asks-waiting.json');

/** A mesh with one person in your channel, offline until `online` is set. */
function world(opts: { file?: string; now?: () => number } = {}) {
  const state = { online: false, takesAsks: true, friend: false, invites: 0, cancelled: 0 };
  const sent: Array<{ to: string; frame: AskFrame }> = [];
  const went: Array<{ peerId: string; expiresAt: number }> = [];
  const nos: string[] = [];
  const deps: AskDeps = {
    send: (to, frame) => {
      if (!state.online) return false;
      sent.push({ to, frame });
      return true;
    },
    canAsk: () => state.online && state.takesAsks,
    reachable: (peerId) => peerId === GIA,
    isFriend: () => state.friend,
    friends: () => [],
    linkedFriendsWith: () => [],
    findable: () => false,
    nameOf: (peerId) => (peerId === GIA ? 'giacomo' : 'someone'),
    selfName: () => 'kayra',
    self: ME,
    invite: async () => {
      state.invites += 1;
      return { id: String(state.invites), link: `beluga://add#${'a'.repeat(21)}${state.invites}`, expiresAt: 1_000 + state.invites };
    },
    cancel: async () => {
      state.cancelled += 1;
    },
    onAsk: () => undefined,
    onNo: (peerId) => nos.push(peerId),
    onSent: (peerId, expiresAt) => went.push({ peerId, expiresAt }),
  };
  const waiting = new WaitingAsks(opts.file ?? file(), opts.now);
  return { state, sent, went, nos, asks: new FriendAsks(deps, waiting), waiting };
}

describe('a friend request to someone offline in your channel', () => {
  it('waits instead of failing, with no invitation made yet, and says until when', async () => {
    const w = world({ now: () => 5_000 });
    expect(await w.asks.ask(GIA)).toEqual({ expiresAt: 5_000 + WAIT_MS, waiting: true });
    expect(w.state.invites).toBe(0);
    expect(w.asks.pending()).toEqual([{ peerId: GIA, name: 'giacomo', since: 5_000, expiresAt: 5_000 + WAIT_MS }]);
  });

  it('goes out as a fresh invitation once their Mac says hello, once only', async () => {
    const w = world();
    await w.asks.ask(GIA);
    await w.asks.flush(GIA);
    expect(w.sent).toEqual([]);
    w.state.online = true;
    await Promise.all([w.asks.flush(GIA), w.asks.flush(GIA)]);
    expect(w.sent).toEqual([{ to: GIA, frame: { t: 'fr_ask', link: expect.stringMatching(/^beluga:\/\/add#/), exp: 1_001 } }]);
    expect(w.went).toEqual([{ peerId: GIA, expiresAt: 1_001 }]);
    expect(w.asks.pending()).toEqual([]);
    await w.asks.flush(GIA);
    expect(w.sent).toHaveLength(1);
  });

  it('keeps waiting while their Beluga is too old to take it', async () => {
    const w = world();
    await w.asks.ask(GIA);
    w.state.online = true;
    w.state.takesAsks = false;
    await w.asks.flush(GIA);
    expect(w.sent).toEqual([]);
    expect(w.asks.pending()).toHaveLength(1);
  });

  it('still fails for someone you share no channel with', async () => {
    const w = world();
    await expect(w.asks.ask('x'.repeat(32))).rejects.toThrow(/isn’t online right now/);
  });

  it('is let go once you are friends, or they said not now', async () => {
    const w = world();
    await w.asks.ask(GIA);
    w.asks.handle(GIA, { t: 'fr_no' });
    expect(w.nos).toEqual([GIA]);
    expect(w.asks.pending()).toEqual([]);

    await w.asks.ask(GIA);
    w.state.friend = true;
    expect(w.asks.pending()).toEqual([]);
    w.state.online = true;
    await w.asks.flush(GIA);
    expect(w.sent).toEqual([]);
  });

  it('survives a restart, and runs out after its wait', async () => {
    const at = file();
    let now = 10_000;
    await world({ file: at, now: () => now }).asks.ask(GIA);
    expect(world({ file: at, now: () => now }).asks.pending()).toHaveLength(1);
    now += WAIT_MS;
    expect(world({ file: at, now: () => now }).asks.pending()).toEqual([]);
  });
});
