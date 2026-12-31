import { afterEach, describe, expect, it } from 'vitest';
import { ProjectKeys, TeamInvites } from '../../src/core/team/project-invites.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type TeamMac, teamMac } from './helpers.js';

/** A team on a project with no shared repository: a friend is asked by name, and says which project of theirs it is. */

let net: Crowd | undefined;
const macs: TeamMac[] = [];
afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

async function mac(name: string, projects: Parameters<typeof teamMac>[2]): Promise<TeamMac> {
  net ??= await crowd();
  const keys = new ProjectKeys(null);
  const m = await teamMac(net, name, projects, ({ team }) => [new TeamInvites(team, keys)], {}, { invitedOf: (id) => keys.of(id) });
  macs.push(m);
  return m;
}
const invites = (m: TeamMac) => m.store.getState().team.projectInvites ?? [];
const mates = (m: TeamMac, project: string): string[] => (m.store.getState().team.teams[project]?.mates ?? []).map((x) => x.name);

describe('a team by invitation', () => {
  it('forms once the friend picks their project, and only then', async () => {
    const a = await mac('ata', [{ id: 'pa', name: 'Lantern' }]);
    const b = await mac('kay', [{ id: 'pk', name: 'my-lantern' }, { id: 'pr', name: 'api', repo: 'acme/api' }]);
    await befriend(a.person, b.person);
    await settle(() => a.person.mesh.belugaOf(b.id)?.can.includes('team.invite'));
    expect(b.store.getState().team.byInvite).toEqual(['pk']);
    await a.team.part(TeamInvites).invite('pa', b.id);
    await settle(() => invites(b).length);
    expect(invites(b)[0]).toMatchObject({ name: 'ata', label: 'Lantern' });
    expect([mates(a, 'pa'), mates(b, 'pk')]).toEqual([[], []]);
    // A project that is a repository's isn't it.
    await expect(b.team.part(TeamInvites).answer(invites(b)[0]!.id, 'pr')).rejects.toThrow('acme/api');
    await b.team.part(TeamInvites).answer(invites(b)[0]!.id, 'pk');
    await settle(() => mates(a, 'pa')[0] === 'kay' && mates(b, 'pk')[0] === 'ata');
    expect(invites(b)).toEqual([]);
    // One on a repository is found by it: nobody is asked by name.
    await expect(b.team.part(TeamInvites).invite('pr', a.id)).rejects.toThrow('acme/api');
  });

  it('is nothing after a no', async () => {
    const a = await mac('ata', [{ id: 'pa', name: 'Lantern' }]);
    const b = await mac('kay', [{ id: 'pk', name: 'my-lantern' }]);
    await befriend(a.person, b.person);
    await settle(() => a.person.mesh.belugaOf(b.id)?.can.includes('team.invite'));
    await a.team.part(TeamInvites).invite('pa', b.id);
    await settle(() => invites(b).length);
    await b.team.part(TeamInvites).answer(invites(b)[0]!.id, undefined);
    expect(invites(b)).toEqual([]);
    expect(mates(b, 'pk')).toEqual([]);
    await settle(() => !a.store.getState().team.offers.length);
  });
});
