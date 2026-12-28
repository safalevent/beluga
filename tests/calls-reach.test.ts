import { describe, expect, it } from 'vitest';
import { type CallLinks, CallService } from '../src/core/calls/service.js';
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

  it('never errors for a friend whose Beluga can’t say so (older Macs)', async () => {
    const t = pair({ bobConfirms: false, deliver: () => false });
    expect(t.me.start(DM).reach).toBeUndefined();
    t.clock.now += RING_CONFIRM_MS + 1;
    t.me.tick();
    expect(t.views[ME]?.[DM]?.mine).toBe('in');
    expect(t.toasts).toEqual([]);
  });
});
