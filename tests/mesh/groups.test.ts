import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MeshLink } from '../../src/net/mesh/link.js';
import { type Crowd, type Person, befriend, crowd, settle, texts } from './helpers.js';

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

const id = (p: Person): string => p.identity.peerId;

/** ann and four people she's friends with (who don't know each other), in one group. */
async function team(names: readonly string[]): Promise<{ people: Person[]; groupId: string }> {
  const people = await Promise.all(names.map((n) => net.add(n)));
  const [admin, ...rest] = people as [Person, ...Person[]];
  for (const p of rest) await befriend(admin, p);
  const group = admin.mesh.createGroup('launch', rest.map(id));
  // Everyone gets the group and links up with everyone else in it (they were strangers).
  for (const p of rest) await settle(() => p.group(group.id)?.active);
  for (const p of people) await settle(() => p.group(group.id)?.members.every((m) => m.online));
  return { people, groupId: group.id };
}

describe('groups without a host', () => {

  it('removing someone: they learn of it, are dropped, and can’t read what comes after', async () => {
    const { people, groupId } = await team(['ivy', 'jon', 'kim']);
    const [ivy, jon, kim] = people as [Person, Person, Person];
    ivy.mesh.sendGroup(groupId, 'before');
    await settle(() => texts(kim, groupId).includes('before'));
    ivy.mesh.removeMember(groupId, id(kim));
    await settle(() => kim.group(groupId)?.active === false);
    await settle(() => jon.group(groupId)?.members.length === 2);
    jon.mesh.sendGroup(groupId, 'after');
    await settle(() => texts(ivy, groupId).includes('after'));
    // kim keeps the history up to her removal and nothing after.
    expect(texts(kim, groupId)).toEqual(['before']);
    expect(kim.mesh.groupHistory(groupId).some((m) => m.text === 'after')).toBe(false);
    // jon and kim weren't friends: once she's out they're no longer linked.
    await settle(() => !jon.mesh.summary().groups.find((g) => g.id === groupId)?.members.some((m) => m.peerId === id(kim)));
    expect(() => kim.mesh.sendGroup(groupId, 'hello?')).toThrow(/not in this group/);
  }, 60_000);

  it('joins by invite link: automatically, or once an admin approves', async () => {
    const { people, groupId } = await team(['lea', 'max']);
    const [lea, max] = people as [Person, Person];
    const nia = await net.add('nia');
    const auto = await lea.mesh.groupInvite(groupId, { auto: true });
    expect(auto.link).toMatch(/^beluga:\/\/join#/);
    expect(await nia.mesh.accept(auto.link)).toMatchObject({ kind: 'group', groupId, status: 'joined' });
    await settle(() => nia.group(groupId)?.active);
    await settle(() => max.group(groupId)?.members.some((m) => m.peerId === id(nia) && m.online));
    nia.mesh.sendGroup(groupId, 'hello, I am nia');
    await settle(() => texts(max, groupId).includes('hello, I am nia'));

    // Asking: the request waits for an admin.
    const oli = await net.add('oli');
    const ask = await lea.mesh.groupInvite(groupId);
    expect(await oli.mesh.accept(ask.code)).toMatchObject({ kind: 'group', status: 'waiting' });
    expect(oli.mesh.summary().pendingJoins).toEqual([expect.objectContaining({ groupId })]);
    await settle(() => lea.group(groupId)?.requests.length === 1);
    expect(max.group(groupId)?.requests).toEqual([]); // only admins see requests
    expect(() => max.mesh.approve(groupId, id(oli))).toThrow(/Only admins/);
    lea.mesh.approve(groupId, id(oli));
    await settle(() => oli.group(groupId)?.active);
    expect(oli.mesh.summary().pendingJoins).toEqual([]);
    expect(lea.group(groupId)?.requests).toEqual([]);
    lea.mesh.sendGroup(groupId, 'welcome oli');
    await settle(() => texts(oli, groupId).includes('welcome oli'));
    // Messages from before oli joined stay unreadable for oli.
    expect(oli.mesh.groupHistory(groupId).find((m) => m.from === id(nia))?.status).toBe('locked');
    // Someone removed can't slip back in with an automatic link: an admin has to approve.
    lea.mesh.removeMember(groupId, id(nia));
    await settle(() => nia.group(groupId)?.active === false);
    expect(await nia.mesh.accept(auto.link)).toMatchObject({ kind: 'group', status: 'waiting' });
  }, 90_000);

  it('drops the link of someone who keeps sending forged entries', async () => {
    const { people, groupId } = await team(['pam', 'quin']);
    const [pam, quin] = people as [Person, Person];
    const linkTo = (p: Person, peerId: string): MeshLink => (p.mesh as unknown as { links: { get(id: string): MeshLink } }).links.get(peerId);
    const link = linkTo(quin, id(pam));
    const closed = new Promise<number>((resolve) => link.on('close', resolve));
    const forged = { id: 'ab'.repeat(32), group: groupId, author: id(quin), lamport: 1, parents: ['cd'.repeat(32)], type: 'rename', ts: 1, body: { name: 'x' }, sig: 'AA==' };
    for (let i = 0; i < 3; i++) link.send({ t: 'g_entries', group: groupId, entries: Array.from({ length: 100 }, () => forged) });
    expect(await closed).toBe(4029);
    // They link again (it isn't a ban), and the group still works.
    await settle(() => pam.group(groupId)?.members.every((m) => m.online));
    quin.mesh.sendGroup(groupId, 'still here');
    await settle(() => texts(pam, groupId).includes('still here'));
  }, 60_000);
});
