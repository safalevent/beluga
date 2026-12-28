import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type NoticeEvent } from '../../src/core/notify.js';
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
});

describe('the card on the wire', () => {
  it('older Macs drop the task extra and keep the words; malformed ones are dropped', () => {
    expect(parseExtras({ task: { id: 't_abcdefghijk', role: 'request' } })).toEqual({ task: { id: 't_abcdefghijk', role: 'request' } });
    expect(parseExtras({ task: { id: 'nope', role: 'request' } })).toBeUndefined();
  });
});
