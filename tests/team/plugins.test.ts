import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NoticeEvent } from '../../src/core/notify.js';
import { teamCall } from '../../src/plugins/team/calls.js';
import type { PluginEvent, PluginsTeamState, TeamView } from '../../src/plugins/team/model.js';
import { type PluginFacts, PluginTeams } from '../../src/plugins/team/plugin-teams.js';
import { attachPluginTeams } from '../../src/plugins/team/registry.js';
import { PluginTeamPart } from '../../src/plugins/team/team-part.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type TeamMac, teamMac } from './helpers.js';

/**
 * What a plugin shares with a project's team, between Macs on a local network: nothing before a yes,
 * everything after it, changes made apart, claims, and people who aren't linked with each other.
 */

const PLUGIN = 'cards';
interface Mac {
  readonly mac: TeamMac;
  readonly teams: PluginTeams;
  readonly project: string;
  readonly events: PluginEvent[];
  readonly notices: NoticeEvent[];
  readonly given: string[];
  readonly facts: Map<string, PluginFacts>;
  readonly shown: () => PluginsTeamState;
  readonly call: (name: string, ...args: unknown[]) => Promise<unknown>;
}

let net: Crowd | undefined;
const all: Mac[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const m of all.splice(0)) {
    await m.mac.close();
    m.teams.stop();
  }
  await net?.close();
  net = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const cards = (version = '1.0.0'): PluginFacts => ({ name: 'Cards', version, on: true, team: true, notify: true, muted: false });

async function mac(name: string, has: readonly PluginFacts[] = [cards()]): Promise<Mac> {
  net ??= await crowd();
  const project = `p-${name}`;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-plugin-team-'));
  dirs.push(dir);
  const facts = new Map(has.map((f) => [PLUGIN, f]));
  const [events, notices, given]: [PluginEvent[], NoticeEvent[], string[]] = [[], [], []];
  let shown: PluginsTeamState = { shares: [], offers: [], asks: [] };
  const teams = new PluginTeams({
    file: path.join(dir, 'teams.json'),
    dirFor: (id) => path.join(dir, id),
    plugin: (id) => facts.get(id),
    plugins: () => [...facts.keys()],
    project: (id) => (id === project ? { name: 'api' } : undefined),
    projects: () => [project],
    self: () => ({ id: '', name, me: true }),
    emit: (e) => events.push(e),
    notify: (e) => notices.push(e),
    show: (s) => (shown = s),
    give: async (id, peer) => void given.push(`${id}>${peer}`),
  });
  const session = {};
  attachPluginTeams(session, teams);
  const m = await teamMac(net, name, [{ id: project, name: 'api', repo: 'acme/api' }], ({ team }) => [new PluginTeamPart(team, session)]);
  const made: Mac = { mac: m, teams, project, events, notices, given, facts, shown: () => shown, call: (call, ...args) => teamCall(teams, facts.get(PLUGIN), { plugin: PLUGIN, project }, call, args) };
  all.push(made);
  return made;
}

async function team(a: Mac, b: Mac): Promise<void> {
  await befriend(a.mac.person, b.mac.person);
  const offered = (m: Mac, other: Mac) => m.mac.store.getState().team.offers.find((o) => o.peerId === other.mac.id);
  await settle(() => offered(a, b) && offered(b, a));
  a.mac.team.answer(b.mac.id, a.project, true);
  await settle(() => offered(b, a)?.state === 'invited');
  b.mac.team.answer(a.mac.id, b.project, true);
  await settle(() => a.mac.team.linksOf(a.project).some((l) => l.peerId === b.mac.id) && b.mac.team.linksOf(b.project).some((l) => l.peerId === a.mac.id));
}
const yes = (m: Mac): void => m.teams.share(PLUGIN, m.project, true);
const get = (m: Mac, key: string): Promise<unknown> => m.call('shared.get', key);
const has = (m: Mac, key: string, value: unknown) => until(async () => JSON.stringify(await get(m, key)) === JSON.stringify(value));
/** As `settle`, for an answer that comes later. */
async function until(fn: () => Promise<unknown>): Promise<void> {
  const end = Date.now() + 15_000;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('It didn’t come');
    await pause(15);
  }
}
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('a plugin and a project’s team', () => {
  it('shares nothing before both said yes, and all of it after; then each change comes over', async () => {
    const [a, b] = [await mac('ata'), await mac('kay')];
    await a.call('shared.set', 'card/1', { title: 'Lamp' });
    await team(a, b);
    expect(a.shown().shares).toEqual([{ plugin: PLUGIN, project: a.project, state: 'ask', people: ['kay'], using: [] }]);
    yes(a);
    await pause(400);
    expect(await get(b, 'card/1')).toBeUndefined();
    expect((await a.call('people') as TeamView).people[0]!.version).toBeUndefined();

    yes(b);
    await has(b, 'card/1', { title: 'Lamp' });
    expect(await b.call('shared.entry', 'card/1')).toMatchObject({ by: { id: a.mac.id, name: 'ata' } });
    expect((await a.call('people') as TeamView)).toMatchObject({ sharing: 'on', people: [{ name: 'kay', online: true, version: '1.0.0' }] });

    await b.call('shared.set', 'card/1', { title: 'Lamp and oil' });
    await has(a, 'card/1', { title: 'Lamp and oil' });
    await a.call('shared.remove', 'card/1');
    await until(async () => Object.keys((await b.call('shared.all')) as object).length === 0);
    expect(b.events.filter((e) => e.kind === 'shared').at(-1)?.data).toMatchObject({ key: 'card/1', removed: true, by: { name: 'ata' } });

    // A no: what is here stays, and nothing goes over any more.
    a.teams.share(PLUGIN, a.project, false);
    await a.call('shared.set', 'mine', 1);
    await b.call('shared.set', 'yours', 2);
    await pause(400);
    expect([await get(b, 'mine'), await get(a, 'yours')]).toEqual([undefined, undefined]);
  });

  it('brings changes made apart together, and keeps the one that lost', async () => {
    const [a, b] = [await mac('ata'), await mac('kay')];
    await team(a, b);
    yes(a);
    yes(b);
    await a.call('shared.set', 'intro', 'one');
    await has(b, 'intro', 'one');
    await b.mac.stop();
    await a.call('shared.set', 'intro', 'from ata');
    await a.call('shared.set', 'only-a', true);
    await b.call('shared.set', 'intro', 'from kay');
    await b.call('shared.set', 'only-b', true);
    await b.mac.start();
    await has(a, 'only-b', true);
    await has(b, 'only-a', true);
    await until(async () => (await get(a, 'intro')) === (await get(b, 'intro')));
    const winner = await get(a, 'intro');
    const lost = winner === 'from ata' ? 'from kay' : 'from ata';
    for (const m of [a, b]) await until(async () => ((await m.call('shared.older', 'intro')) as Array<{ value: unknown }>)[0]?.value === lost);
  });

  it('lets only one of two hold a claim, and says when it can’t be sure', async () => {
    const [a, b] = [await mac('ata'), await mac('kay')];
    await team(a, b);
    yes(a);
    yes(b);
    await until(async () => ((await a.call('people')) as TeamView).people[0]?.version && ((await b.call('people')) as TeamView).people[0]?.version);
    const both = (await Promise.all([a.call('claim', 'card/1'), b.call('claim', 'card/1')])) as Array<{ mine: boolean; by: { name: string } }>;
    expect(both.filter((c) => c.mine)).toHaveLength(1);
    const [holder, other] = both[0]!.mine ? [a, b] : [b, a];
    expect(await other.call('claim', 'card/1')).toMatchObject({ mine: false, by: { name: holder.mac.name } });
    await holder.call('release', 'card/1');
    await until(async () => ((await other.call('claims')) as unknown[]).length === 0);
    await holder.mac.stop();
    await settle(() => !other.mac.person.mesh.isLinked(holder.mac.id));
    expect(await other.call('claim', 'card/1')).toMatchObject({ mine: true, sure: false });
    // A claim is Beluga's own: a plugin sees it only as one.
    expect(await other.call('shared.all')).toEqual({});
    await expect(other.call('shared.set', '~claim/card/1', 1)).rejects.toThrow('can’t start with');
  });

  it('reaches someone who is on the team through another, with data, a word, a place and a notification', async () => {
    const [a, b, c] = [await mac('ata'), await mac('kay'), await mac('mia')];
    await team(a, b);
    await team(b, c);
    for (const m of [a, b, c]) yes(m);
    await until(async () => ((await a.call('people')) as TeamView).people.find((p) => p.name === 'mia')?.version);
    await a.call('shared.set', 'k', 'v');
    await has(c, 'k', 'v');
    await a.call('say', 'wave', { hi: 1 });
    await settle(() => c.events.some((e) => e.kind === 'say' && (e.data as { topic: string }).topic === 'wave'));
    expect(c.events.filter((e) => e.kind === 'say')).toHaveLength(1);
    await a.call('here', { card: 'k' });
    await until(async () => ((await c.call('people')) as TeamView).people.find((p) => p.name === 'ata')?.here);
    await a.call('tell', c.mac.id, { title: 'Your answer is needed', body: 'Card 1', ref: 'k' });
    await settle(() => c.notices.some((n) => n.title === 'Your answer is needed'));
    expect(c.notices.filter((n) => n.title === 'Your answer is needed')).toEqual([expect.objectContaining({ body: 'Card 1 · ata, in Cards', channel: expect.stringContaining('plugin:cards?') })]);
    expect(b.notices.some((n) => n.title === 'Your answer is needed')).toBe(false);
  });

  it('offers a plugin the team uses, asks a teammate for it, and sends only after their yes', async () => {
    const [a, b] = [await mac('ata'), await mac('kay', [])];
    await team(a, b);
    yes(a);
    await settle(() => b.shown().offers.length);
    expect(b.shown().offers[0]).toMatchObject({ plugin: PLUGIN, name: 'Cards', version: '1.0.0', by: [{ name: 'ata' }] });
    expect(b.notices.some((n) => n.title === 'ata uses the plugin Cards on api')).toBe(true);
    b.teams.askFor(PLUGIN, b.project);
    await settle(() => a.shown().asks.length);
    expect(a.given).toEqual([]);
    expect(b.teams.wantedFile(a.mac.id, 'cards-1.0.0.zip')).toBe(true);
    expect(b.teams.wantedFile(a.mac.id, 'other-1.0.0.zip')).toBe(false);
    await a.teams.answerAsk(a.shown().asks[0]!.id, true);
    expect(a.given).toEqual([`${PLUGIN}>${b.mac.id}`]);
  });

  it('gives no plugin more than it may', async () => {
    const a = await mac('ata', [{ ...cards(), team: false, notify: false }]);
    await expect(a.call('people')).rejects.toThrow('"team"');
    await expect(a.call('notify', { title: 'x' })).rejects.toThrow('"notify"');
    a.facts.set(PLUGIN, cards());
    await expect(a.call('share', true)).rejects.toThrow('There is no share');
    await expect(a.call('shared.set', 'k', 'x'.repeat(600 * 1024))).rejects.toThrow('KB');
    const first = (await a.call('shared.set', 'k', 1)) as { version: string };
    await a.call('shared.set', 'k', 2, { if: first.version });
    await expect(a.call('shared.set', 'k', 3, { if: first.version })).rejects.toThrow('changed meanwhile');
  });
});
