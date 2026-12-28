import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Node, node, task } from './helpers.js';

/**
 * Asking a friend whose laptop is closed (BLG-705): the request waits for them for the outbox's
 * week, not a day; it says when it reached their computer; and when it ends here without their answer,
 * the Claude that asked hears so instead of waiting on nothing.
 */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

const DAY = 24 * 3600_000;

async function pair(a: string, b: string, clock: () => number): Promise<[Node, Node]> {
  const x = await node(net, a, { now: clock });
  const y = await node(net, b);
  await befriend(x.person, y.person);
  x.trust(y.id, 'trusted');
  y.trust(x.id, 'trusted');
  return [x, y];
}

const tick = (n: Node): void => (n.gw as unknown as { tick(): void }).tick();

async function offline(asker: Node, friend: Node): Promise<void> {
  await friend.stop();
  await settle(() => !asker.person.friend(friend.id)?.online);
}

describe('asking a friend whose Mac is off', () => {

  it('a week without them: it fails, nothing is left to go out, and the asking Claude hears it', async () => {
    let clock = Date.now();
    const [kit, lou] = await pair('kit', 'lou', () => clock);
    await offline(kit, lou);
    const t = kit.gw.ask({ person: 'lou', ask: 'send me the slides', by: 'agent', conversation: 'dm:kit-lou' });
    clock += 8 * DAY;
    tick(kit);
    expect(task(kit, t.id)?.state).toBe('failed');
    expect(kit.gw.book.waiting(lou.id)).toHaveLength(0);
    expect(kit.resumes).toHaveLength(1);
    expect(kit.resumes[0]).toMatchObject({ channel: 'dm:kit-lou' });
  }, 90_000);
});
