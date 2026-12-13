import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TaskView, inRoom, tasksIn } from '../../src/core/gateway/model.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { node, task } from './helpers.js';

/** Every room's chat is the channel `room`: a task asked there stays in the room it was asked in. */

const sent = (extra: Partial<TaskView>): TaskView => ({ id: 't_x', direction: 'sent', peerId: 'p', peerName: 'safal', kind: 'ask', ask: 'a report', needs: [], by: 'agent', state: 'cancelled', steps: [], createdAt: 1, updatedAt: 1, ...extra }) as TaskView;

describe('which room a task belongs to', () => {
  it('a room-chat task is in the room it was asked in; one with no room is in none', () => {
    expect(inRoom(sent({ conversation: 'room', room: "Kayra's room" }), "Kayra's room")).toBe(true);
    expect(inRoom(sent({ conversation: 'room', room: "Kayra's room" }), "rstagi's room")).toBe(false);
    expect(inRoom(sent({ conversation: 'room' }), "rstagi's room")).toBe(false);
    // Other conversations are their own already.
    expect(inRoom(sent({ conversation: 'ws:abc' }), "rstagi's room")).toBe(true);
  });

  it("the room chat shows only this room's tasks", () => {
    const tasks = [sent({ id: 't_old', conversation: 'room' }), sent({ id: 't_mine', conversation: 'room', room: "Kayra's room" }), sent({ id: 't_here', conversation: 'room', room: "rstagi's room" })];
    const state = { room: "rstagi's room", gateway: { tasks } } as unknown as Parameters<typeof tasksIn>[0];
    expect(tasksIn(state, 'room').map((t) => t.id)).toEqual(['t_here']);
  });
});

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
