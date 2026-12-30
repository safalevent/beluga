import { afterEach, describe, expect, it } from 'vitest';
import type { Board } from '../../src/core/board/board.js';
import type { IssueFields, Provider, RemoteIssue } from '../../src/core/board/sync/provider.js';
import { TaskSync } from '../../src/core/board/sync/sync.js';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type PartsFor, type TeamMac, teamMac } from './helpers.js';

/**
 * Linear on a team board that more than one teammate syncs: every issue there is one task on every
 * Mac, and a task made here goes to Linear once, whoever's Mac sends it.
 */

const KEY = `lin_api_${'a'.repeat(40)}`;

/** One Linear team in memory, shared by every Mac's sync (as the real one is). */
class SharedLinear implements Provider {
  readonly kind = 'linear' as const;
  readonly issues = new Map<string, RemoteIssue>();
  creates = 0;
  private n = 0;
  private t = 1_000;

  add(fields: Partial<RemoteIssue> & { title: string }): RemoteIssue {
    const id = `r${++this.n}`;
    const issue: RemoteIssue = { id, key: `ENG-${this.n}`, url: `https://linear.app/acme/issue/ENG-${this.n}`, description: '', status: 'todo', priority: 'none', labels: [], updatedAt: ++this.t, ...fields };
    this.issues.set(id, issue);
    return issue;
  }

  async teams() {
    return { workspace: 'Acme', teams: [{ id: 't1', key: 'ENG', name: 'Engineering' }] };
  }

  async people() {
    return [];
  }

  async changed(_team: string, since: number | undefined) {
    return [...this.issues.values()].filter((i) => since === undefined || i.updatedAt > since).sort((a, b) => a.updatedAt - b.updatedAt);
  }

  async create(_team: string, f: IssueFields) {
    this.creates++;
    return this.add({ ...f, title: f.title });
  }

  async update(_team: string, id: string, f: Partial<IssueFields>) {
    const next = { ...this.issues.get(id)!, ...f, updatedAt: ++this.t } as RemoteIssue;
    this.issues.set(id, next);
    return next;
  }
}

let net: Crowd | undefined;
const macs: TeamMac[] = [];
const syncs = new Map<string, TaskSync>();
let linear = new SharedLinear();

afterEach(async () => {
  for (const s of syncs.values()) s.stop();
  syncs.clear();
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
  linear = new SharedLinear();
});

/** Each Mac: its team board, and its own sync with the one Linear team (a second's wait before sending a claimed task). */
const withTracker: PartsFor = ({ team, board, store, name }) => {
  const teamSync = new TeamBoardSync(team, { board, live: () => false, dir: null });
  const sync = new TaskSync({ store, board, file: null, provider: () => linear, soonMs: 1_000 });
  sync.useTeam(teamSync);
  syncs.set(name, sync);
  return [teamSync];
};

async function teamUp(a: TeamMac, pa: string, b: TeamMac, pb: string): Promise<void> {
  await settle(() => a.store.getState().team.offers.find((o) => o.peerId === b.id && o.projectId === pa) && b.store.getState().team.offers.find((o) => o.peerId === a.id && o.projectId === pb));
  a.team.answer(b.id, pa, true);
  await settle(() => b.store.getState().team.offers.find((o) => o.peerId === a.id && o.state === 'invited'));
  b.team.answer(a.id, pb, true);
  await settle(() => a.store.getState().team.teams[pa]?.mates.some((m) => m.peerId === b.id) && b.store.getState().team.teams[pb]?.mates.some((m) => m.peerId === a.id));
}

const live = (board: Board, projectId: string) => board.list().filter((i) => i.projectId === projectId);
const connect = (name: string, projectId: string) => syncs.get(name)!.connect(projectId, { provider: 'linear', key: KEY, teamId: 't1', auto: false });

async function twoMacs(): Promise<{ ata: TeamMac; kay: TeamMac }> {
  net = await crowd();
  const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], withTracker);
  const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'acme-api', repo: 'acme/api' }], withTracker);
  macs.push(ata, kay);
  await befriend(ata.person, kay.person);
  await teamUp(ata, 'pa', kay, 'pk');
  return { ata, kay };
}

describe('Linear on a team board, synced from more than one Mac', () => {

  it('an issue both Macs brought over at once settles into one task on both', async () => {
    const { ata, kay } = await twoMacs();
    await connect('ata', 'pa');
    await connect('kay', 'pk');
    await Promise.all([syncs.get('ata')!.settled(), syncs.get('kay')!.settled()]);

    linear.add({ title: 'Made in Linear' });
    await Promise.all([syncs.get('ata')!.sync('pa'), syncs.get('kay')!.sync('pk')]);
    const one = (b: Board, p: string) => (live(b, p).length === 1 ? live(b, p)[0]!.id : undefined);
    await settle(() => one(ata.board, 'pa') && one(ata.board, 'pa') === one(kay.board, 'pk'));
    const [a] = live(ata.board, 'pa');
    const [k] = live(kay.board, 'pk');
    expect(a!.id).toBe(k!.id);
    expect(a!.link?.id).toBe('r1');
    expect(linear.creates).toBe(0);
  }, 20_000);
});
