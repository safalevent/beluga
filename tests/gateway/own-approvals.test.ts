import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Gateway, type MeshNode } from '../../src/core/gateway/gateway.js';
import { ANSWER } from '../../src/core/gateway/own-approvals.js';
import { OwnAsks } from '../../src/core/gateway/own-asks.js';
import type { Answer } from '../../src/core/gateway/serve.js';
import { Store, initialState } from '../../src/core/store.js';
import { waitFor } from '../helpers.js';
import { FakeClaude } from './helpers.js';

/**
 * Two computers of one person (BLG-1786): a friend's ask reaches the one in use and runs on the idle
 * one. What it asks shows on both, and is answered once.
 */

const ME = 'me-00000001';
const FRIEND = 'friend-0001';
const MINI = 'a'.repeat(64);
const BOOK = 'b'.repeat(64);

interface Card {
  readonly title: string;
  readonly task?: string;
  open: boolean;
  answer(a: Answer): void;
  expire(): void;
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

/** Your computers, linked to each other in memory; every ask goes to the mini. `shows`: where the mini shows its cards too. */
function yours(shows: readonly string[]) {
  const all = new Map<string, ReturnType<typeof computer>>();
  const send = (from: string) => (channel: string, payload: unknown, to?: string): number => {
    const targets = [...all].filter(([a]) => a !== from && (!to || a === to));
    for (const [, c] of targets) c.heard(from, channel, structuredClone(payload));
    return targets.length;
  };
  function computer(addr: string, name: string) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-own-approvals-'));
    const store = new Store(initialState('room'));
    const claude = new FakeClaude();
    const cards: Card[] = [];
    const sent: Array<{ m?: { t: string; status?: string } }> = [];
    let frame!: (from: string, raw: unknown) => void;
    const gw = new Gateway({
      store,
      dir,
      scratch: dir,
      selfId: () => ME,
      selfName: () => 'bran',
      deviceName: () => name,
      agent: () => claude,
      approve: (_kind, title, _detail, _peer, task) => {
        let resolve!: (a: Answer) => void;
        let expired = false;
        const answer = new Promise<Answer>((r) => (resolve = r));
        const end = (a: Answer): void => ((card.open = false), resolve(a));
        const card: Card = { title, ...(task ? { task } : {}), open: true, answer: end, expire: () => ((expired = true), end('no')) };
        cards.push(card);
        return { id: `${name}-${cards.length}`, answer, expired: () => expired, withdraw: () => end('no') };
      },
      resume: () => undefined,
      projectRoot: () => undefined,
      projects: () => [],
      loadNote: () => '',
      saveNote: () => undefined,
    });
    const mesh: MeshNode = {
      peerId: ME,
      isFriend: (id) => id === FRIEND,
      isLinked: () => true,
      sendGateway: (_id, payload) => (sent.push(payload as never), true),
      nameFor: () => 'kayra',
      listen: (h) => ((frame = h.frame), () => undefined),
    } as MeshNode;
    const own = new OwnAsks({ self: addr, send: send(addr), target: () => MINI, linkedVia: () => undefined }, { deliver: (from, raw) => gw.onForwarded(from, raw), sendOut: () => true });
    gw.attachOwn(own);
    gw.attachMesh(mesh);
    gw.ownApprovals.attach({ targets: () => (addr === MINI ? shows : []), send: send(addr) });
    cleanup.push(() => (gw.stop(), rmSync(dir, { recursive: true, force: true })));
    const c = {
      gw,
      store,
      claude,
      cards,
      frame: (raw: unknown) => frame(FRIEND, raw),
      heard: (from: string, channel: string, payload: unknown) => void (own.heard(from, channel, payload) || gw.ownApprovals.heard(from, channel, payload)),
      results: () => sent.flatMap((f) => (f.m?.t === 'task_result' ? [f.m.status] : [])),
    };
    all.set(addr, c);
    return c;
  }
  return { mini: computer(MINI, 'Mac mini'), book: computer(BOOK, 'MacBook Pro') };
}

const ID = 't_aaaaaaaaaaaa';
const ask = (frame = 'frame-00001') => ({ f: frame, m: { t: 'task_request', id: ID, from: FRIEND, to: ME, ask: 'which computer is this?', ts: Date.now() } });

describe('a friend’s ask that runs on a computer you aren’t at', () => {
  it('shows on the one you use, runs once where it was sent, and your answer clears it everywhere', async () => {
    const { mini, book } = yours([BOOK]);
    book.frame(ask());
    await waitFor(() => mini.cards.length === 1 && book.cards.length === 1);
    expect(book.cards[0]!.title).toContain('Mac mini');
    expect(book.store.getState().gateway.tasks).toMatchObject([{ id: ID, state: 'awaiting_approval', runsOn: 'Mac mini', mirrored: true }]);
    // Sent again meanwhile: no second card, and no second run.
    book.frame(ask('frame-00002'));
    book.gw.decide(ID, { answer: 'yes' });
    await waitFor(() => mini.results().length > 0);
    expect(mini.results()).toEqual(['done']);
    book.frame(ask('frame-00003'));
    expect([mini.claude.runs.length, book.claude.runs.length, mini.cards.length, book.cards.length]).toEqual([1, 0, 1, 1]);
    expect([mini.cards[0]!.open, book.cards[0]!.open]).toEqual([false, false]);
    expect(book.store.getState().gateway.tasks).toEqual([]);
  });

  it('shows nothing on the one you use when that isn’t told (how it was, and with an older Beluga)', async () => {
    const { mini, book } = yours([]);
    book.frame(ask());
    await waitFor(() => mini.cards.length === 1);
    expect(book.cards).toEqual([]);
    mini.cards[0]!.expire();
    await waitFor(() => mini.results().length > 0);
    expect(mini.results()).toEqual(['failed']);
  });

  it('takes only your answer: a card taken back, expired or gone with its computer is never a no', async () => {
    const { mini, book } = yours([BOOK]);
    book.frame(ask());
    await waitFor(() => book.cards.length === 1);
    const state = () => mini.gw.get(ID)?.state;
    // An answer from a computer it wasn't shown on.
    mini.heard('c'.repeat(64), ANSWER, { id: 'Mac mini-1', decision: { answer: 'yes' } });
    // The mini goes away: its card goes too. Back, it shows again.
    book.gw.ownApprovals.sibling(MINI, false);
    expect(book.cards[0]!.open).toBe(false);
    mini.gw.ownApprovals.sibling(BOOK, true);
    await waitFor(() => book.cards.length === 2);
    // Nobody answers on the MacBook: the mini still waits.
    book.cards[1]!.expire();
    await Promise.resolve();
    expect(state()).toBe('awaiting_approval');
    mini.gw.ownApprovals.sibling(BOOK, true);
    await waitFor(() => book.cards.length === 3);
    // Declined on the mini itself: cleared here, answered once.
    mini.cards[0]!.answer('no');
    await waitFor(() => !book.cards[2]!.open);
    expect(mini.results()).toEqual(['declined']);
    expect(mini.claude.runs).toHaveLength(0);
  });
});
