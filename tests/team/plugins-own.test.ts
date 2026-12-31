import { afterEach, describe, expect, it } from 'vitest';
import { TeamBoards } from '../../src/core/team/service.js';
import { teamCall } from '../../src/plugins/team/calls.js';
import type { PluginEvent, TeamView } from '../../src/plugins/team/model.js';
import { type PluginFacts, PluginTeams } from '../../src/plugins/team/plugin-teams.js';
import { attachPluginTeams } from '../../src/plugins/team/registry.js';
import { PluginTeamPart } from '../../src/plugins/team/team-part.js';
import { waitFor } from '../helpers.js';
import { API, Computer, FRIEND, Home, repoOf, storeWith } from './own-computers.js';

/** One person with two computers, and a friend on their team whose Mac reaches only one of them. */

const undo: Array<() => void> = [];
afterEach(() => {
  for (const fn of undo.splice(0).reverse()) fn();
});
const FACTS: PluginFacts = { name: 'Cards', version: '1.0.0', on: true, team: true, notify: true, muted: false };

async function computer(home: Home, letter: string) {
  const mesh = new Computer(letter.repeat(64), home);
  const project = `p${letter}`;
  const store = storeWith([{ id: project, name: 'api' }]);
  const events: PluginEvent[] = [];
  const teams = new PluginTeams({ file: undefined, dirFor: () => undefined, plugin: (id) => (id === 'cards' ? FACTS : undefined), plugins: () => ['cards'], project: () => ({ name: 'api' }), projects: () => [project], self: () => ({ id: '', name: 'Kay', me: true }), emit: (e) => events.push(e), notify: () => undefined, show: () => undefined, give: async () => undefined });
  const session = {};
  attachPluginTeams(session, teams);
  const team = new TeamBoards({ store, mesh, dir: null, repoOf: repoOf(store) });
  team.account.putLink({ id: 'tl_link_0001', peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: 1 });
  team.account.putMember(API, { peerId: FRIEND, name: 'Ata', since: 1, on: true, at: 1 });
  team.use(new PluginTeamPart(team, session));
  await team.start();
  undo.push(() => (team.stop(), teams.stop()));
  teams.share('cards', project, true);
  return { mesh, teams, events, call: (name: string, ...args: unknown[]) => teamCall(teams, FACTS, { plugin: 'cards', project }, name, args) };
}

describe('a plugin on two computers of one person', () => {
  it('has one set of data, one claim, and hears a friend who reached only the other', async () => {
    const home = new Home();
    const [mini, book] = [await computer(home, 'a'), await computer(home, 'b')];
    home.link(mini.mesh, book.mesh);
    await mini.call('shared.set', 'card/1', 'Lamp');
    await waitFor(() => book.teams.entry('cards', 'pb', 'card/1')?.value === 'Lamp');
    expect(book.teams.entry('cards', 'pb', 'card/1')!.by).toMatchObject({ me: true });

    // The friend's Mac says what it uses, and a word of the moment, to the mini alone.
    const say = (m: object): boolean => mini.mesh.emit('team', FRIEND, { f: Math.random().toString(36).slice(2).padEnd(12, '0'), m });
    say({ k: 'plug_have', link: 'tl_link_0001', of: FRIEND, dev: 'one', name: 'Ata', at: Date.now(), plugins: [{ id: 'cards', name: 'Cards', version: '1.2.0' }] });
    const people = async (c: typeof book) => ((await c.call('people')) as TeamView).people;
    await waitFor(() => book.teams.people('cards', 'pb').people[0]?.version === '1.2.0');
    // Another computer of theirs without it takes nothing back.
    say({ k: 'plug_have', link: 'tl_link_0001', of: FRIEND, dev: 'two', name: 'Ata', at: Date.now() + 1, plugins: [] });
    await new Promise((r) => setTimeout(r, 50));
    expect([(await people(mini))[0]!.version, (await people(book))[0]!.version]).toEqual(['1.2.0', '1.2.0']);
    say({ k: 'plug_live', link: 'tl_link_0001', plugin: 'cards', id: 'word_0001', from: FRIEND, name: 'Ata', what: 'say', topic: 'wave', data: 1 });
    await waitFor(() => book.events.some((e) => e.kind === 'say') && mini.events.some((e) => e.kind === 'say'));

    await mini.call('claim', 'card/1');
    await waitFor(() => book.teams.claims('cards', 'pb').length);
    expect(book.teams.claims('cards', 'pb')[0]).toMatchObject({ mine: false, by: { me: true } });
    expect(await book.call('claim', 'card/1')).toMatchObject({ mine: false });
  });
});
