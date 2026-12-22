import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tasksIn } from '../../src/core/gateway/model.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { node, task } from './helpers.js';

/** Every room's chat is the channel `room`: a task asked there stays in the room it was asked in. */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

describe('a task asked from a room chat', () => {
  it('saves its room, and its answer starts no turn in another room', async () => {
    const kay = await node(net, 'kayR');
    const bob = await node(net, 'bobR');
    await befriend(kay.person, bob.person);
    bob.trust(kay.id, 'full');
    kay.trust(bob.id, 'trusted');
    kay.store.dispatch({ type: 'room', room: "Kayra's room" });

    const here = kay.gw.ask({ person: 'bobR', ask: 'what time is it', by: 'agent', conversation: 'room' });
    expect(task(kay, here.id)?.room).toBe("Kayra's room");
    await settle(() => task(kay, here.id)?.state === 'done');
    await settle(() => kay.resumes.length === 1);
    expect(kay.resumes[0]?.channel).toBe('room');

    // Asked in your room, answered after you joined another one: no turn starts in that room's chat.
    const away = kay.gw.ask({ person: 'bobR', ask: 'and the date', by: 'agent', conversation: 'room' });
    kay.store.dispatch({ type: 'room', room: "rstagi's room" });
    await settle(() => task(kay, away.id)?.state === 'done');
    expect(kay.resumes).toHaveLength(1);
    expect(tasksIn(kay.store.getState(), 'room').map((t) => t.id)).toEqual([]);
  }, 30_000);
});
