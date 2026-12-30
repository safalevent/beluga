import { afterEach, describe, expect, it } from 'vitest';
import type { IssueFields, Provider, RemoteIssue } from '../../src/core/board/sync/provider.js';
import { TaskSync } from '../../src/core/board/sync/sync.js';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { TeamContext } from '../../src/core/team/context-share.js';
import { TeamMsg, forOlder } from '../../src/core/team/protocol.js';
import { isTrackerKey, trackerRec } from '../../src/core/team/tracker-key.js';
import { jiraKey, youTrackKey } from '../../src/shared/tracker-keys.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type TeamMac, teamMac } from './helpers.js';

/** Friends found through the tracker project their boards sync with (BLG-1942). */

const TOKEN = 'a'.repeat(40);
const KEY = `lin_api_${TOKEN}`;

/** One Linear in memory for everyone: two teams, one issue in the first. */
const issue: RemoteIssue = { id: 'r1', key: 'ENG-1', url: 'https://linear.app/acme/issue/ENG-1', title: 'From Linear', description: '', status: 'todo', priority: 'none', labels: [], updatedAt: 1_000 };
const linear: Provider = {
  kind: 'linear',
  teams: async () => ({ workspace: 'Acme', teams: [{ id: 't1', key: 'ENG', name: 'Engineering' }, { id: 't2', key: 'DES', name: 'Design' }] }),
  people: async () => [],
  changed: async (team, since) => (team === 't1' && (since === undefined || since < issue.updatedAt) ? [issue] : []),
  create: async (_t, f: IssueFields) => {
    created.push(f.title);
    return { ...issue, ...f, id: `made-${created.length}`, key: `ENG-${created.length + 1}` };
  },
  update: async () => issue,
};

const created: string[] = [];
const live = new Set<string>();
let net: Crowd | undefined;
const macs: TeamMac[] = [];
const syncs = new Map<string, TaskSync>();
afterEach(async () => {
  for (const s of syncs.values()) s.stop();
  syncs.clear();
  created.length = 0;
  live.clear();
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

async function mac(name: string, id: string, repo: string, more: ReadonlyArray<{ id: string; name: string }> = []): Promise<TeamMac> {
  const m = await teamMac(
    net!,
    name,
    [{ id, name, repo }, ...more],
    ({ team, board, store }) => {
      const teamSync = new TeamBoardSync(team, { board, live: (ws) => live.has(ws), dir: null });
      const sync = new TaskSync({ store, board, file: null, provider: () => linear, soonMs: 200 });
      sync.useTeam(teamSync);
      syncs.set(name, sync);
      return [teamSync, new TeamContext(team, board)];
    },
    {},
    {
      trackerOf: (p) => {
        const t = syncs.get(name)?.tracked(p);
        return t && trackerRec(t);
      },
    },
  );
  macs.push(m);
  return m;
}
const connect = (name: string, id: string, teamId = 't1') => syncs.get(name)!.connect(id, { provider: 'linear', key: KEY, teamId, auto: false });
const offer = (m: TeamMac) => m.store.getState().team.offers[0];
const mates = (m: TeamMac, id: string) => m.store.getState().team.teams[id]?.mates ?? [];

describe('a team through a tracker', () => {
  it('forms once both say yes, keeps the board in step and nothing of the repository, and ends with the sync', async () => {
    net = await crowd();
    const ata = await mac('ata', 'pa', 'acme/api');
    const kay = await mac('kay', 'pk', 'acme/web');
    await befriend(ata.person, kay.person);
    ata.board.setContext('pa', 'Ata’s own code', 'ata');
    await connect('ata', 'pa');
    await connect('kay', 'pk');
    await settle(() => offer(ata) && offer(kay));
    expect(offer(ata)).toMatchObject({ repo: 'Engineering in Linear', tracker: true, state: 'found' });

    ata.team.answer(kay.id, 'pa', true);
    await settle(() => offer(kay)?.state === 'invited');
    expect(mates(kay, 'pk')).toEqual([]);
    kay.team.answer(ata.id, 'pk', true);
    await settle(() => mates(ata, 'pa')[0] && mates(kay, 'pk')[0]);
    expect(mates(kay, 'pk')[0]).toMatchObject({ peerId: ata.id, tasksOnly: true });

    // The issue both had brought over is one task, and a task that isn't in the tracker comes too.
    ata.board.create({ projectId: 'pa', title: 'Only here' }, { kind: 'person', id: ata.id, name: 'ata' });
    const titles = (): string[] => kay.board.list().map((i) => i.title).sort();
    await settle(() => titles().join() === 'From Linear,Only here');
    expect(kay.board.state().projects.pk?.context).toBeUndefined();
    expect(kay.team.repoLinksOf('pk')).toEqual([]);

    // Another tracker project: not that team any more, on both.
    await connect('kay', 'pk', 't2');
    await settle(() => !mates(ata, 'pa').length && !mates(kay, 'pk').length);
  }, 30_000);

  it('friends with the repository too get one offer, the repository’s, and one team', async () => {
    net = await crowd();
    const ata = await mac('ata', 'pa', 'acme/api');
    const kay = await mac('kay', 'pk', 'acme/api');
    await connect('ata', 'pa');
    await connect('kay', 'pk');
    await befriend(ata.person, kay.person);
    await settle(() => offer(ata) && offer(kay));
    ata.team.answer(kay.id, 'pa', true);
    await settle(() => offer(kay)?.state === 'invited');
    kay.team.answer(ata.id, 'pk', true);
    await settle(() => mates(ata, 'pa')[0] && mates(kay, 'pk')[0]);
    await ata.team.refreshRepos();
    await kay.team.refreshRepos();
    for (const [m, id] of [[ata, 'pa'], [kay, 'pk']] as const) {
      expect(m.store.getState().team.offers).toEqual([]);
      expect(m.team.account.live().map((l) => l.repo)).toEqual(['github.com/acme/api']);
      expect(mates(m, id)[0]?.tasksOnly).toBeUndefined();
    }
  }, 30_000);
});

describe('a team through a tracker, on a board with work of its own', () => {
  it('keeps the copy someone works on, never sends a teammate’s own task, and stays with the project you said yes on', async () => {
    net = await crowd();
    const ata = await mac('ata', 'pa', 'acme/api');
    // The first by id would be the other project, which syncs with the same Linear team.
    const kay = await mac('kay', 'pk', 'acme/web', [{ id: 'aa-other', name: 'other' }]);
    const kays = { kind: 'person' as const, id: kay.id, name: 'kay' };
    await connect('ata', 'pa');
    await syncs.get('ata')!.settled();
    await connect('kay', 'pk');
    await syncs.get('kay')!.settled();
    // Kay's copy is the newer one, and it has her worktree.
    const mine = kay.board.list().find((i) => i.title === 'From Linear')!;
    live.add('w1');
    kay.board.linkWorktree(mine.id, 'w1', { name: 'w1' }, kays);
    await befriend(ata.person, kay.person);
    await settle(() => offer(ata) && offer(kay));
    ata.team.answer(kay.id, 'pa', true);
    await settle(() => offer(kay)?.state === 'invited');
    kay.team.answer(ata.id, 'pk', true);
    const one = (m: TeamMac) => m.board.list().filter((i) => i.title === 'From Linear').map((i) => i.id).join();
    await settle(() => one(ata) === mine.id && one(kay) === mine.id);

    // Hers to send, or not: Ata's sync leaves it alone, also once the team is over.
    syncs.get('kay')!.stop();
    kay.board.create({ projectId: 'pk', title: 'Kay keeps this out of Linear' }, kays);
    await settle(() => ata.board.list().some((i) => i.title.startsWith('Kay keeps')));
    await syncs.get('ata')!.sync('pa');

    // Her other project syncs with the team too: it never takes the team over.
    await connect('kay', 'aa-other');
    await kay.team.refreshRepos();
    kay.board.create({ projectId: 'aa-other', title: 'Another project’s' }, kays);
    // Disconnected while friends were off: left all the same once they're back.
    await kay.stop();
    syncs.get('kay')!.disconnect('pk');
    const kept = syncs.get('kay')!;
    await kay.start();
    syncs.get('kay')!.stop();
    syncs.set('kay', kept);
    await kay.team.refreshRepos();
    await settle(() => !mates(ata, 'pa').length && !mates(kay, 'pk').length && !mates(kay, 'aa-other').length);
    await syncs.get('ata')!.sync('pa');
    expect(created.filter((t) => t.startsWith('Kay keeps'))).toEqual([]);
    expect(ata.board.list().some((i) => i.title.startsWith('Another'))).toBe(false);
  }, 30_000);
});

describe('a tracker project’s key', () => {
  it('is the same however the address was typed, differs by site, and is no repository’s', () => {
    const jira = (site: string) => trackerRec({ provider: 'jira', key: jiraKey({ site, email: 'a@acme.com', token: TOKEN }), teamId: '10100', team: 'Platform' });
    expect(jira('acme')).toEqual(jira('https://Acme.atlassian.net/jira/boards'));
    expect(jira('acme')?.key).not.toBe(jira('other')?.key);
    const yt = (site: string) => trackerRec({ provider: 'youtrack', key: youTrackKey({ site, token: `perm-${TOKEN}` }), teamId: '0-1', team: 'Platform' })?.key;
    expect(yt('acme.youtrack.cloud/issues/PLAT')).toBe(yt('acme'));
    expect(yt('tracker.acme.dev/one')).not.toBe(yt('tracker.acme.dev/two'));
    expect(yt('acme')).not.toContain(TOKEN);
    expect(isTrackerKey(yt('acme'))).toBe(true);
    expect(isTrackerKey('github.com/tracker/api')).toBe(false);
  });
});

it('a Beluga from before YouTrack gets its changes as Beluga’s own, not a frame it drops', () => {
  const by = { kind: 'person', id: 'sync:youtrack', name: 'YouTrack' } as const;
  const m = TeamMsg.parse({ k: 'ops', link: 'tl_aaaaaaaa', tasks: [{ id: 't1', fields: {}, acts: [{ id: 'a1', at: 1, by, kind: 'created', text: 'made this' }], born: { at: 1, by, origin: 'sync' } }] });
  expect(JSON.stringify(forOlder(m))).not.toContain('sync:youtrack');
});
