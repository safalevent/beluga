import { describe, expect, it } from 'vitest';
import { runAsAsker } from '../src/core/client-context.js';
import { attachSentinel } from '../src/core/sentinel/registry.js';
import { Sentinels } from '../src/core/sentinel/sentinels.js';
import { CoverHere, attachCoverHere } from '../src/factory/cover-here.js';
import { CoverHome } from '../src/factory/cover-home.js';
import { sideStore } from '../src/factory/cover-store.js';
import { askerFor } from '../src/factory/sentinel-rule.js';
import { serveFactorySentinels } from '../src/factory/sentinel-launch.js';
import type { Workspace } from '../src/workspaces/types.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';
import { fakeClaude, fakePlaces, project, setup } from './sentinel-fakes.js';

/** A factory that covers for a member's computer, over the members' real links (BLG-1810). */

const net = useFactoryNet();

describe('covering over the link', () => {
  it('a member’s sentinel runs there while their computer is off, seen by nobody there, and comes back whole', async () => {
    const { box, alice, bob, screenA, screenB, fid } = await net.factoryWithTwo();
    const clock = { t: Date.parse('2026-03-02T08:00:00Z') };
    const now = (): number => clock.t;
    const made: Workspace[] = [];
    const chats = (): void => box.store.dispatch({ type: 'projects', projects: [{ ...project('there-1', 'bob-api'), workspaces: made }] });
    chats();
    const { places } = fakePlaces();
    const base = { store: box.store, dir: null, selfId: () => box.identity.peerId, notify: () => undefined, envFor: () => ({}), tickMs: 0, now, tz: 'UTC', wakeSettleMs: 0 };
    const own = new Sentinels(base);
    attachSentinel(box.session, own);
    serveFactorySentinels(box.session, box.store, own, box.factory!);
    let asAlice: unknown;
    const here = new CoverHere({
      file: null,
      now,
      tickMs: 0,
      member: (peer) => box.factory!.policy.isMember(peer),
      agents: () => ['claude'],
      has: () => 'same',
      place: () => 'build-box',
      planUsed: () => undefined,
      engine: (hooks) =>
        new Sentinels({
          ...base,
          ...hooks,
          store: sideStore(box.store),
          claude: fakeClaude((a) => `The SECRET-REPORT, written in ${a.channel}`).claude,
          as: (s, make) => runAsAsker({ ...askerFor(s)!, cover: true }, make),
          places: {
            ...places,
            projectChat: async (projectId, title) => {
              const { currentAsker } = await import('../src/core/client-context.js');
              asAlice = currentAsker();
              made.push({ id: 'chat-0a1b2c3d', projectId, name: title, path: '/code/bob-api', kind: 'chat', createdAt: clock.t, askedBy: currentAsker() } as unknown as Workspace);
              chats();
              return { channel: 'ws:chat-0a1b2c3d', workspaceId: 'chat-0a1b2c3d' };
            },
          },
        }),
    });
    attachCoverHere(box.session, here);
    let cover: CoverHome | undefined;
    const c = setup({ store: alice.store, now, tz: 'UTC', selfId: () => alice.identity.peerId, held: (s) => cover?.held(s) ?? false });
    alice.store.dispatch({ type: 'projects', projects: [project('api', 'bob-api')] });
    const sync = c.sentinels.syncPort();
    cover = new CoverHome({
      port: c.sentinels.coverPort(),
      file: null,
      now,
      beatMs: 0,
      factory: () => fid,
      setFactory: () => undefined,
      factories: () => (alice.store.getState().factories ?? []).map((f) => ({ ...f, you: { ...f.you, signIns: ['claude' as const] } })),
      joined: () => true,
      call: (f, method, args) => alice.machines.callFactory(f.slice(0, 16), method, args),
      computer: () => ({ id: 'a'.repeat(16), name: 'MacBook' }),
      projectRef: (id) => sync.projectRef(id),
      tz: () => 'UTC',
      pick: () => ({ runtime: 'claude' }),
      notify: () => undefined,
    });
    net.cleanup(() => (cover!.stop(), here.stop(), own.stopAll(), c.sentinels.stopAll()));
    await waitFor(() => alice.store.getState().factories?.[0]?.online === true && Boolean(alice.store.getState().factories?.[0]?.sentinels), 10_000);

    const s = c.sentinels.create({ name: 'Nightly secret', projectId: 'api', trigger: { kind: 'schedule', every: 'day', at: '09:00', missed: 'catch-up' }, steps: [{ kind: 'claude', name: 'Look', where: 'project', prompt: 'Read the plan' }] });
    c.sentinels.pause(s.id, false);
    await cover.beat();
    await cover.goodbye();
    clock.t = Date.parse('2026-03-02T09:00:10Z');
    here.tick();
    await waitFor(() => here.engine.runsOf(s.id)[0]?.state === 'done', 10_000);
    expect(asAlice).toMatchObject({ kind: 'member', id: alice.identity.peerId, sentinel: true, cover: true });

    // Nobody there is shown it: not the other member, not an admin, not its owner's own window on the factory.
    for (const screen of [screenA, screenB]) {
      const seen = JSON.stringify([screen.store.getDomain().sentinel, screen.store.getDomain().projects, await screen.call('factory.list')]);
      for (const word of ['Nightly secret', 'SECRET-REPORT', 'chat-0a1b2c3d']) expect(seen).not.toContain(word);
    }
    const [run] = here.engine.runsOf(s.id);
    await expect(screenB.call('sentinel.runGet', run!.id)).rejects.toThrow(/isn’t on this factory/);
    const { token } = (await screenB.call('sentinel.coverTake', [run!.id])) as { token: string };
    expect(await screenB.call('sentinel.coverChunk', token, 0)).not.toContain('SECRET-REPORT');
    expect(bob.store.getState().sentinel.items).toEqual([]);

    clock.t = Date.parse('2026-03-02T10:00:00Z');
    await cover.beat();
    clock.t += 31_000;
    await cover.beat();
    expect(c.sentinels.runsOf(s.id)).toMatchObject([{ id: run!.id, state: 'done', on: { factory: 'build-box' } }]);
    // Whole, also where it names a conversation nobody is shown.
    expect(c.sentinels.runGet(run!.id).report).toBe('The SECRET-REPORT, written in ws:chat-0a1b2c3d');
    expect(here.engine.runsOf(s.id)).toEqual([]);

    // Alice leaves the factory: nothing of hers stays.
    here.forget(alice.identity.peerId);
    expect(here.engine.list()).toEqual([]);
  }, 60_000);
});
