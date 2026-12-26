import { afterEach, describe, expect, it } from 'vitest';
import { needsYou, tasksView } from '../../src/companion/views.js';
import { filterIssues } from '../../src/core/board/model.js';
import type { TaskView } from '../../src/core/gateway/model.js';
import { TeamAssign } from '../../src/core/team/assign.js';
import { givenNeedId } from '../../src/core/team/model.js';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { TASK_FEATURES } from '../../src/net/mesh/features.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type PartsFor, type TeamMac, personOf, teamMac } from './helpers.js';

/** BLG-223: assigning a team task to a teammate reaches them as a notification. Their Claude is asked in a chat, never given a task (BLG-262). */

let net: Crowd | undefined;
const macs: TeamMac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

const parts: PartsFor = ({ team, board, dir }) => {
  const sync = new TeamBoardSync(team, { board, live: () => false, dir });
  return [sync, new TeamAssign(team, { board, sync, dir, settleMs: 300 })];
};

async function pair(): Promise<[TeamMac, TeamMac]> {
  net = await crowd();
  const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], parts);
  const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'kays-api', repo: 'acme/api' }], parts);
  macs.push(ata, kay);
  // Their gateways listen (a Mac without one is told the cannotTake way, see below).
  for (const m of [ata, kay]) m.person.mesh.offer(TASK_FEATURES, true);
  await befriend(ata.person, kay.person);
  await settle(() => ata.store.getState().team.offers[0] && kay.store.getState().team.offers[0]);
  ata.team.answer(kay.id, 'pa', true);
  await settle(() => kay.store.getState().team.offers[0]?.state === 'invited');
  kay.team.answer(ata.id, 'pk', true);
  await settle(() => ata.store.getState().team.teams.pa && kay.store.getState().team.teams.pk);
  return [ata, kay];
}

describe('assigning team tasks', () => {
  it('to a teammate: their My Tasks, a notification and a phone card until they’ve seen it', async () => {
    const [ata, kay] = await pair();
    const t = ata.board.create({ projectId: 'pa', title: 'Fix the login' }, personOf(ata));
    await settle(() => kay.board.get(t.id));
    ata.board.update(t.id, { assignee: personOf(kay) }, personOf(ata));

    const inbox = await settle(() => kay.store.getState().team.assigned.find((a) => a.issueId === t.id));
    expect(inbox).toMatchObject({ by: 'ata', byId: ata.id, title: 'Fix the login' });
    expect(filterIssues(kay.store.getState().board, { scope: 'mine', selfId: kay.id }).map((i) => i.id)).toEqual([t.id]);
    const card = needsYou(kay.store.getState()).find((n) => n.id === givenNeedId(ata.id));
    expect(card).toMatchObject({ topic: `task:${t.id}` });
    const told = await settle(() => kay.notices.find((n) => n.tag === 'task'));
    expect(told).toMatchObject({ title: `ata gave you ${kay.board.get(t.id)!.key}`, need: card!.id });
    // Ata's own Mac doesn't notify ata.
    expect(ata.notices.some((n) => n.tag === 'task')).toBe(false);

    // Seen: out of the inbox, still kay's.
    kay.team.part(TeamAssign).ack(t.id);
    expect(kay.store.getState().team.assigned).toEqual([]);
    expect(kay.board.get(t.id)!.assignee).toEqual(personOf(kay));
    // Both boards say who has it.
    expect(tasksView(ata.store.getState()).projects[0]?.groups.flatMap((g) => g.tasks).find((x) => x.id === t.id)?.assignee).toBe('kay');
  }, 60_000);

  it('several from one teammate are one card and one notification, all seen with one Got It', async () => {
    const [ata, kay] = await pair();
    const part = kay.team.part(TeamAssign);
    const give = (title: string): void => {
      const t = kay.board.create({ projectId: 'pk', title }, personOf(ata));
      kay.board.update(t.id, { assignee: personOf(kay) }, personOf(ata));
      (part as unknown as { theirs(i: unknown, f: unknown): void }).theirs(kay.board.get(t.id), { v: personOf(kay), l: 1, a: ata.id });
    };
    for (const title of ['One', 'Two', 'Three']) give(title);
    const cards = () => needsYou(kay.store.getState()).filter((n) => n.id === givenNeedId(ata.id));
    expect(cards()).toMatchObject([{ topic: 'tasks' }]);
    expect(cards()[0]!.detail?.split('\n')).toHaveLength(3);
    await settle(() => kay.notices.some((n) => n.tag === 'task'));
    expect(kay.notices.filter((n) => n.tag === 'task')).toHaveLength(1);
    part.ackFrom(ata.id);
    expect(cards()).toEqual([]);
    // Seen isn't hidden for good: the next one they give shows.
    give('Four');
    expect(cards()).toHaveLength(1);
  }, 60_000);

  it('your own assignment passed back by a teammate is no card: nobody gave it to you', async () => {
    const [ata, kay] = await pair();
    const t = kay.board.create({ projectId: 'pk', title: 'Mine already' }, personOf(kay));
    // The assignee field kay set, reaching kay again through ata (another computer of kay's, or a fresh record).
    const part = kay.team.part(TeamAssign) as unknown as { theirs(i: unknown, f: unknown): void };
    part.theirs(kay.board.get(t.id), { v: personOf(kay), l: 99, a: kay.id });
    expect(kay.store.getState().team.assigned).toEqual([]);
    expect(kay.notices.some((n) => n.tag === 'task')).toBe(false);
    void ata;
  }, 60_000);

  it('a task given to a teammate’s Claude before still takes its answer: proof and a note for both', async () => {
    const [ata, kay] = await pair();
    const t = ata.board.create({ projectId: 'pa', title: 'Add rate limits' }, personOf(ata));
    await settle(() => kay.board.get(t.id));
    // A request sent the old way, saved on ata's Mac (team-asks.json).
    (ata.team.part(TeamAssign) as unknown as { asked: unknown[] }).asked = [{ task: 't_1', issueId: t.id, peerId: kay.id, at: 1 }];
    const done = { id: 't_1', direction: 'sent', peerId: kay.id, peerName: 'kay', kind: 'ask', ask: '', needs: [], by: 'person', state: 'done', steps: [], createdAt: 1, updatedAt: 2, result: { status: 'done', summary: 'Added a limiter in middleware.ts; tests pass', files: [], log: [] } } as unknown as TaskView;
    ata.store.dispatch({ type: 'gw_task', task: done });
    const here = ata.board.get(t.id)!;
    expect(here.proof.at(-1)).toMatchObject({ kind: 'text', title: "What kay's Claude did", by: { kind: 'claude', owner: kay.id } });
    await settle(() => kay.board.get(t.id)?.activity.some((a) => a.body === 'Added a limiter in middleware.ts; tests pass'));
  }, 60_000);
});
