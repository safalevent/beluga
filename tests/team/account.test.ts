import { EventEmitter } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store, initialState } from '../../src/core/store.js';
import { type RelayPort, TeamSatellite } from '../../src/core/team/account.js';
import type { TeamMsg } from '../../src/core/team/protocol.js';
import { TeamBoards, type TeamMesh } from '../../src/core/team/service.js';
import { networkFiles } from '../../src/machines/always-on-bundle.js';
import type { Project } from '../../src/workspaces/types.js';

/**
 * Team-ups follow the account (BLG-1476): a team-up made while computer B was you on the network
 * still reaches B's project after computer A took the network over, through A, both ways.
 */

const A = 'aaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbb';
const YOU = 'you-peer-id';
const FRIEND = 'friend-peer-id';

/** One side of a link between you and the friend (whichever computer of yours holds it). */
class FakeMesh extends EventEmitter implements TeamMesh {
  other?: FakeMesh;
  constructor(
    readonly peerId: string,
    private readonly friend: string,
  ) {
    super();
  }
  isFriend = (p: string): boolean => p === this.friend;
  isLinked = (p: string): boolean => p === this.friend && Boolean(this.other);
  nameFor = (p: string): string => p;
  belugaOf = (): undefined => undefined;
  offer = (): void => undefined;
  sendTeam(_p: string, payload: unknown): boolean {
    const to = this.other;
    if (!to) return false;
    setImmediate(() => to.emit('team', this.peerId, payload));
    return true;
  }
}

/** Two ends of a device link between two computers of yours. */
function devicePair(): [RelayPort, RelayPort] {
  class End extends EventEmitter {
    isOpen = true;
    peer!: End;
    send(text: string): void {
      const p = this.peer;
      setImmediate(() => p.emit('message', text));
    }
    close(): void {
      if (!this.isOpen) return;
      this.isOpen = false;
      this.peer.isOpen = false;
      this.emit('close');
      this.peer.emit('close');
    }
  }
  const a = new End();
  const b = new End();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

function storeWith(projects: Array<{ id: string; name: string }>): Store {
  const store = new Store(initialState('test', 'ask'));
  store.dispatch({ type: 'projects', projects: projects.map((p) => ({ ...p, root: `/tmp/${p.name}`, base: 'origin/main', workspaces: [] }) as unknown as Project) });
  return store;
}

const repos: Record<string, string> = { api: 'acme/api', web: 'acme/web', theirs: 'acme/api' };
const repoOf = (store: Store) => async (id: string) => {
  const name = store.getState().projects.find((p) => p.id === id)?.name;
  const repo = name ? repos[name] : undefined;
  if (!repo) return undefined;
  const [owner, r] = repo.split('/') as [string, string];
  return { host: 'github.com', owner, repo: r, url: `https://github.com/${repo}` };
};

/** A part that keeps what it's handed. */
const recorder = (): { got: TeamMsg[]; part: { receive: (from: string, m: TeamMsg) => boolean } } => {
  const got: TeamMsg[] = [];
  return { got, part: { receive: (_from, m) => (m.k === 'context' ? (got.push(m), true) : false) } };
};

describe('team-ups across your computers (BLG-1476)', () => {
  it('a team-up made while B was you still reaches B’s project after A takes over', async () => {
    // B is you on the network. Its project "api" (id p1) and the friend's are the same repository.
    const dirB = mkdtempSync(path.join(tmpdir(), 'team-b-'));
    const meshB = new FakeMesh(YOU, FRIEND);
    const meshF = new FakeMesh(FRIEND, YOU);
    meshB.other = meshF;
    meshF.other = meshB;
    const storeB = storeWith([{ id: 'p1', name: 'api' }]);
    const hubB = new TeamBoards({ store: storeB, mesh: meshB, dir: dirB, repoOf: repoOf(storeB), here: B });
    const storeF = storeWith([{ id: 'pf', name: 'theirs' }]);
    const friendParts = recorder();
    const friend = new TeamBoards({ store: storeF, mesh: meshF, dir: null, repoOf: repoOf(storeF) });
    friend.use(friendParts.part);
    await hubB.start();
    await friend.start();
    meshB.emit('link', FRIEND);
    meshF.emit('link', YOU);
    await settle();
    hubB.answer(FRIEND, 'p1', true);
    await settle();
    friend.answer(YOU, 'pf', true);
    await settle();
    const link = hubB.allLinks()[0]!;
    expect(link).toMatchObject({ peerId: FRIEND, projectId: 'p1' });
    hubB.stop();

    // The network moves to A: the team files go with it, as the handover sends them.
    const moved = networkFiles(dirB);
    expect(moved).toEqual(expect.arrayContaining(['teams.json', 'team-roster.json']));
    expect(JSON.parse(readFileSync(path.join(dirB, 'teams.json'), 'utf8')).links[0]).toMatchObject({ machine: B, projectId: 'p1' });
    const dirA = mkdtempSync(path.join(tmpdir(), 'team-a-'));
    for (const f of moved) copyFileSync(path.join(dirB, f), path.join(dirA, f));
    // A has a project of its own under the same id (same folder path), another repository.
    const meshA = new FakeMesh(YOU, FRIEND);
    meshA.other = meshF;
    meshF.other = meshA;
    const storeA = storeWith([{ id: 'p1', name: 'web' }]);
    const hubA = new TeamBoards({ store: storeA, mesh: meshA, dir: dirA, repoOf: repoOf(storeA), here: A });
    await hubA.start();
    // The link is B's project's: none of A's own.
    expect(hubA.allLinks()).toEqual([]);

    // B, no longer you, links to A and runs its projects' part of the team-up.
    const [atHub, atB] = devicePair();
    const sat = new TeamSatellite('');
    sat.setPort(atB);
    hubA.hub!.attach(B, atHub);
    await settle();
    const storeB2 = storeWith([{ id: 'p1', name: 'api' }]);
    const bParts = recorder();
    const satB = new TeamBoards({ store: storeB2, mesh: sat, satellite: sat, dir: mkdtempSync(path.join(tmpdir(), 'team-b2-')), repoOf: repoOf(storeB2), here: B });
    satB.use(bParts.part);
    await satB.start();
    await settle();
    expect(satB.allLinks()).toEqual([expect.objectContaining({ id: link.id, peerId: FRIEND, projectId: 'p1' })]);
    // B's screens show the team on its own project.
    expect(storeB2.getState().team.teams['p1']?.mates.map((m) => m.peerId)).toEqual([FRIEND]);

    // The friend's message for the project reaches B through A, and is acknowledged.
    friend.send(YOU, { k: 'context', link: link.id, text: 'hello from the friend', by: 'Friend', at: 1 });
    await settle();
    expect(bParts.got).toEqual([expect.objectContaining({ k: 'context', text: 'hello from the friend' })]);
    expect(friend.courier.pending(YOU, (m) => m.k === 'context')).toBe(false);

    // B's answer goes out through A, and its ack finds B again.
    satB.send(FRIEND, { k: 'context', link: link.id, text: 'hello back', by: 'You', at: 2 });
    await settle();
    expect(friendParts.got).toEqual([expect.objectContaining({ k: 'context', text: 'hello back' })]);
    expect(satB.courier.pending(FRIEND, (m) => m.k === 'context')).toBe(false);

    satB.stop();
    hubA.stop();
    friend.stop();
  });
});
