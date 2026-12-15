import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { needsYou } from '../../src/companion/views.js';
import { type NoticeEvent, detectNotices } from '../../src/core/notify.js';
import { type Approval, initialState } from '../../src/core/store.js';
import { parseExtras } from '../../src/net/mesh/extras.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Node, node, task } from './helpers.js';

/**
 * Both people see a task between them (BLG-208): its card is posted in their DM (or the channel it
 * was asked from), each side draws it from its own task book, and the one whose Claude ran it hears
 * when it's done.
 */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

const cardIn = (n: Node, conversation: string, id: string) => n.person.mesh.conversation(conversation).find((m) => m.task?.id === id);

describe('a task’s card in the chat both people share', () => {
  it('goes in the DM on both Macs, with words for older ones; the result updates it and tells the one who ran it', async () => {
    const heard: NoticeEvent[] = [];
    const kay = await node(net, 'kayC');
    const bob = await node(net, 'bobC', { notify: (e) => void heard.push(e) });
    await befriend(kay.person, bob.person);
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'trusted');
    const t = kay.gw.ask({ person: 'bobC', ask: 'tidy the hero copy', summary: 'tidy the hero copy', by: 'agent', conversation: 'ws:abc' });
    expect(task(kay, t.id)?.chat).toBe(`dm:${bob.id}`);
    // Kay's own DM with bob holds the card at once; bob's when it arrives.
    expect(cardIn(kay, `dm:${bob.id}`, t.id)).toMatchObject({ mine: true, task: { id: t.id, role: 'request' } });
    await settle(() => cardIn(bob, `dm:${kay.id}`, t.id));
    await settle(() => task(kay, t.id)?.state === 'done');
    expect(task(bob, t.id)?.chat).toBe(`dm:${kay.id}`);
    // The result posts nothing more: the card is the one message.
    expect(kay.person.mesh.conversation(`dm:${bob.id}`).filter((m) => m.task)).toHaveLength(1);
    await settle(() => heard.some((e) => e.tag === 'task' && /finished/.test(e.title)));
    expect(heard.find((e) => /finished/.test(e.title))).toMatchObject({ channel: `dm:${kay.id}` });
  }, 60_000);

  it('goes in the channel it was asked from when they’re in it; someone else there sees only the words', async () => {
    const kay = await node(net, 'kayG');
    const bob = await node(net, 'bobG');
    const cat = await node(net, 'catG');
    await befriend(kay.person, bob.person);
    await befriend(kay.person, cat.person);
    await befriend(bob.person, cat.person);
    const g = kay.person.mesh.createGroup('crew', [bob.id, cat.id]);
    const chat = `group:${g.id}`;
    await settle(() => bob.person.mesh.shares(chat, kay.id) && cat.person.mesh.shares(chat, kay.id));
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'trusted');
    // Sent from bob's Claude's answer there (BLG-353): the task remembers which answer it came from.
    const t = kay.gw.ask({ person: 'bobG', ask: 'check the build', by: 'person', conversation: chat, answer: 'm_answer01' });
    expect(task(kay, t.id)?.chat).toBe(chat);
    expect(task(kay, t.id)?.answer).toBe('m_answer01');
    await settle(() => task(bob, t.id)?.chat === chat);
    await settle(() => cardIn(bob, chat, t.id) && cardIn(cat, chat, t.id));
    expect(task(cat, t.id)).toBeUndefined();
    // Nothing in their DM.
    expect(cardIn(kay, `dm:${bob.id}`, t.id)).toBeUndefined();
  }, 60_000);

  it('a channel the friend isn’t in puts the card in your DM instead', async () => {
    const kay = await node(net, 'kayH');
    const bob = await node(net, 'bobH');
    await befriend(kay.person, bob.person);
    kay.trust(bob.id, 'trusted');
    const t = kay.gw.ask({ person: 'bobH', ask: 'hello', by: 'person', conversation: 'group:0123456789abcdef0123456789abcdef' });
    expect(task(kay, t.id)?.chat).toBe(`dm:${bob.id}`);
  }, 60_000);
});

describe('approvals in the chat (BLG-207)', () => {
  it('a request from a chat is approved there: its approval, notification and phone item point at that chat', async () => {
    const kay = await node(net, 'kayA7');
    const bob = await node(net, 'bobA7');
    await befriend(kay.person, bob.person);
    const t = kay.gw.ask({ person: 'bobA7', ask: 'read the README', by: 'person' });
    await settle(() => bob.approvals.length === 1);
    expect(bob.approvals[0]).toMatchObject({ task: t.id, conversation: `dm:${kay.id}` });
    bob.approvals[0]!.answer('no');
    await settle(() => task(kay, t.id)?.state === 'declined');
    // The approval as Beluga keeps it: the notice opens the chat, the phone's item opens it too.
    const state = initialState('room');
    const approval: Approval = { id: 'a1', kind: 'request', title: "kayA7 wants to: read the README", detail: '', peer: kay.id, task: t.id, channel: `dm:${kay.id}` };
    const next = { ...state, network: { ...state.network, friends: [{ peerId: kay.id, name: 'kayA7' } as never] }, approvals: [approval] };
    expect(detectNotices(state, next)[0]).toMatchObject({ tag: 'approval', channel: `dm:${kay.id}` });
    expect(needsYou(next).find((n) => n.id === 'approval:a1')?.topic).toBe(`chat:dm:${kay.id}`);
  }, 60_000);
});

describe('the card on the wire', () => {
  it('older Macs drop the task extra and keep the words; malformed ones are dropped', () => {
    expect(parseExtras({ task: { id: 't_abcdefghijk', role: 'request' } })).toEqual({ task: { id: 't_abcdefghijk', role: 'request' } });
    expect(parseExtras({ task: { id: 'nope', role: 'request' } })).toBeUndefined();
  });
});
