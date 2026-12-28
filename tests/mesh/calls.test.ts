import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CallService, meshLinks } from '../../src/core/calls/service.js';
import { dmConversation } from '../../src/net/mesh/views.js';
import { type CallView, type CallsView, RING_MS } from '../../src/shared/calls.js';
import { type Crowd, LOSES_A_MESSAGE_ON_WINDOWS, type Person, befriend, crowd, settle } from './helpers.js';

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

interface Phone {
  readonly calls: CallService;
  view: CallsView;
  readonly rings: Array<{ call: CallView; on: boolean }>;
  readonly signals: Array<{ to: string | undefined; from: string; data: string }>;
  readonly toasts: string[];
  /** The screen asking (a Mac window's client id, or `phone:…`). */
  screen: string | undefined;
  clock: number;
}

/** A call service on someone's mesh, with its timers in the test's hands. */
function phone(p: Person): Phone {
  const me: Phone = { calls: undefined as unknown as CallService, view: {}, rings: [], signals: [], toasts: [], screen: 'mac-1', clock: Date.now() };
  (me as { calls: CallService }).calls = new CallService({
    links: meshLinks(p.mesh),
    manual: true,
    now: () => me.clock,
    publish: (v) => (me.view = v),
    signal: (to, s) => me.signals.push({ to, from: s.from, data: s.data }),
    ring: (call, on) => me.rings.push({ call, on }),
    toast: (t) => me.toasts.push(t),
    client: () => me.screen,
  });
  return me;
}

describe('calls between friends (BLG-706)', () => {
  it('rings, answers, passes setup between windows, mutes and hangs up', async () => {
    const ann = await net.add('ann');
    const bob = await net.add('bob');
    await befriend(ann, bob);
    const a = phone(ann);
    const b = phone(bob);
    const toBob = dmConversation(bob.identity.peerId);
    const toAnn = dmConversation(ann.identity.peerId);

    const started = a.calls.start(toBob);
    expect(started.mine).toBe('in');
    await settle(() => b.view[toAnn]?.mine === 'ringing');
    expect(b.view[toAnn]!.ringBy).toBe(ann.identity.peerId);
    expect(b.rings.at(-1)?.on).toBe(true);
    // Bob's computer says it rings there (BLG-1207): Ann's call reads Ringing, not Calling.
    expect(started.reach).toBe('calling');
    await settle(() => a.view[toBob]?.reach === 'ringing');

    // Bob answers from his phone: the call waits for his Mac's window to say it makes his side.
    b.screen = 'phone:abc';
    b.calls.join(toAnn);
    expect(b.view[toAnn]!.mine).toBe('in');
    b.screen = 'mac-2';
    b.calls.set(toAnn, {});
    await settle(() => a.view[toBob]?.people.length === 2);
    expect(a.view[toBob]!.id).toBe(b.view[toAnn]!.id);

    // WebRTC setup goes window to window, to the screen that makes the call.
    expect(a.calls.signal(toBob, bob.identity.peerId, '{"sdp":"offer"}')).toBe(true);
    await settle(() => b.signals.length > 0);
    expect(b.signals[0]).toEqual({ to: 'mac-2', from: ann.identity.peerId, data: '{"sdp":"offer"}' });

    b.calls.set(toAnn, { muted: true });
    await settle(() => a.view[toBob]?.people.find((p) => p.peerId === bob.identity.peerId)?.muted);

    // Bob hangs up: Ann was the last one in, so the call is over for her too.
    b.calls.leave(toAnn);
    await settle(() => a.view[toBob] === undefined);
    expect(a.toasts.at(-1)).toBe('The call ended');
    a.calls.stop();
    b.calls.stop();
  }, 60_000);

  it.skipIf(LOSES_A_MESSAGE_ON_WINDOWS)('a declined direct call ends for the caller; an unanswered one stops ringing', async () => {
    const cy = await net.add('cy');
    const dee = await net.add('dee');
    await befriend(cy, dee);
    const c = phone(cy);
    const d = phone(dee);
    const toDee = dmConversation(dee.identity.peerId);
    const toCy = dmConversation(cy.identity.peerId);

    c.calls.start(toDee);
    await settle(() => d.view[toCy]?.mine === 'ringing');
    d.calls.decline(toCy);
    await settle(() => c.view[toDee] === undefined);
    expect(c.toasts.at(-1)).toMatch(/can’t talk right now/);

    c.calls.start(toDee);
    await settle(() => d.view[toCy]?.mine === 'ringing');
    d.clock += RING_MS + 1;
    d.calls.tick();
    expect(d.rings.at(-1)?.on).toBe(false);
    c.clock += RING_MS + 1;
    c.calls.tick();
    expect(c.toasts.at(-1)).toMatch(/didn’t answer/);
    expect(c.view[toDee]).toBeUndefined();
    c.calls.stop();
    d.calls.stop();
  }, 60_000);

  it('ignores call frames from someone outside the conversation', async () => {
    const hal = await net.add('hal');
    const ivy = await net.add('ivy');
    await befriend(hal, ivy);
    const i = phone(ivy);
    i.calls.receive(hal.identity.peerId, { k: 'ring', call: '0123456789abcdef', g: 'f'.repeat(32), at: 1, state: { muted: false, sharing: false, joinedAt: 1 } });
    i.calls.receive(hal.identity.peerId, { k: 'nonsense' });
    expect(i.view).toEqual({});
    i.calls.stop();
  }, 30_000);
});
