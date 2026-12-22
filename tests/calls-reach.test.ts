import { describe, expect, it } from 'vitest';
import { type CallFrame, type CallLinks, CallService } from '../src/core/calls/service.js';
import { type CallsView, RING_CONFIRM_MS } from '../src/shared/calls.js';

const ME = 'me-peer';
const BOB = 'bob-peer';
const DM = `dm:${BOB}`;

/** Two call services joined by stub links whose delivery the test controls (BLG-1207). */
function pair(opts: { readonly bobConfirms: boolean; readonly deliver: () => boolean }) {
  const clock = { now: 1_000_000 };
  const handlers: Record<string, (from: string, p: unknown) => void> = {};
  const toasts: Array<{ text: string; level?: string }> = [];
  const views: Record<string, CallsView> = { [ME]: {}, [BOB]: {} };
  const links = (self: string, other: string, confirms: boolean): CallLinks => ({
    peerId: self,
    conversations: () => [`dm:${other}`],
    shares: (c, p) => c === `dm:${other}` && p === other,
    peopleIn: (c) => (c === `dm:${other}` ? [other] : []),
    nameFor: (p) => (p === BOB ? 'Bob' : 'Me'),
    sendCall: (p, payload) => {
      if (opts.deliver()) queueMicrotask(() => handlers[p]?.(self, payload));
      return true;
    },
    conversationOf: (from) => `dm:${from}`,
    groupOf: () => undefined,
    confirmsRing: () => confirms,
    onCall: (fn) => {
      handlers[self] = fn;
      return () => undefined;
    },
    onChange: () => () => undefined,
  });
  const host = (self: string, other: string, confirms: boolean) =>
    new CallService({
      links: links(self, other, confirms),
      manual: true,
      now: () => clock.now,
      publish: (v) => (views[self] = v),
      signal: () => undefined,
      ring: () => undefined,
      toast: (text, level) => toasts.push({ text, ...(level ? { level } : {}) }),
      client: () => 'mac-1',
    });
  return { me: host(ME, BOB, opts.bobConfirms), bob: host(BOB, ME, true), clock, toasts, views };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('a call says whether it reached them (BLG-1207)', () => {
  it('reads Calling until their computer says it rings, then Ringing', async () => {
    const t = pair({ bobConfirms: true, deliver: () => true });
    expect(t.me.start(DM).reach).toBe('calling');
    await flush();
    await flush();
    expect(t.views[BOB]?.[`dm:${ME}`]?.mine).toBe('ringing');
    expect(t.views[ME]?.[DM]?.reach).toBe('ringing');
    t.clock.now += RING_CONFIRM_MS + 1;
    t.me.tick();
    expect(t.views[ME]?.[DM]?.mine).toBe('in');
    expect(t.toasts).toEqual([]);
  });

  it('ends with an error when their computer never says it rings', async () => {
    const t = pair({ bobConfirms: true, deliver: () => false });
    t.me.start(DM);
    await flush();
    t.clock.now += RING_CONFIRM_MS - 1;
    t.me.tick();
    expect(t.views[ME]?.[DM]?.mine).toBe('in');
    t.clock.now += 2;
    t.me.tick();
    expect(t.views[ME]?.[DM]).toBeUndefined();
    expect(t.toasts).toHaveLength(1);
    expect(t.toasts[0]!.level).toBe('error');
    expect(t.toasts[0]!.text).toContain('Bob’s computer didn’t get your call');
  });

  it('never errors for a friend whose Beluga can’t say so (older Macs)', async () => {
    const t = pair({ bobConfirms: false, deliver: () => false });
    expect(t.me.start(DM).reach).toBeUndefined();
    t.clock.now += RING_CONFIRM_MS + 1;
    t.me.tick();
    expect(t.views[ME]?.[DM]?.mine).toBe('in');
    expect(t.toasts).toEqual([]);
  });

  it('a ring that only got there late still counts once it did', async () => {
    let up = false;
    const t = pair({ bobConfirms: true, deliver: () => up });
    t.me.start(DM);
    up = true;
    // Bob's computer rings off a later frame (its heartbeat) and says so.
    t.bob.receive(ME, { k: 'ring', call: t.views[ME]![DM]!.id, at: t.clock.now, state: { muted: false, sharing: false, joinedAt: t.clock.now } } satisfies CallFrame);
    await flush();
    t.clock.now += RING_CONFIRM_MS + 1;
    t.me.tick();
    expect(t.views[ME]?.[DM]?.reach).toBe('ringing');
    expect(t.toasts).toEqual([]);
  });
});

