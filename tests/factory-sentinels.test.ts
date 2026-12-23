import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { currentAsker, runAsAsker } from '../src/core/client-context.js';
import type { NoticeEvent } from '../src/core/notify.js';
import type { MetricLine } from '../src/core/sentinel/metrics.js';
import type { MetricSeries, RunSummary, Sentinel, SentinelAction, SentinelDraft } from '../src/core/sentinel/model.js';
import { attachSentinel } from '../src/core/sentinel/registry.js';
import { Sentinels, type SentinelsDeps } from '../src/core/sentinel/sentinels.js';
import { type SyncEntryOf, runStamp } from '../src/core/sentinel/sync-model.js';
import { serveFactorySentinels, startSentinelMirror } from '../src/factory/sentinel-launch.js';
import { SentinelMirror } from '../src/factory/sentinel-mirror.js';
import { askerFor, sentinelRefuses } from '../src/factory/sentinel-rule.js';
import type { FactoryView } from '../src/shared/factory.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';
import { fakeClaude, fakePlaces, project } from './sentinel-fakes.js';

/** Sentinels on a factory (docs/factory.md, Sentinels): whose they are, what comes back, and what never leaves. */

const net = useFactoryNet();
const draft: SentinelDraft = {
  name: 'Nightly check',
  projectId: 'api',
  trigger: { kind: 'schedule', every: 'day', at: '02:00', missed: 'catch-up' },
  steps: [
    { kind: 'claude', name: 'Look', where: 'project', prompt: 'Read the SECRET-PLAN' },
    { kind: 'script', name: 'Count', command: 'wc -l private.txt', cwd: 'project', timeoutSec: 5 },
  ],
};

/** A factory with Alice (its admin) and Bob, its engine, and each one's copy. */
async function twoOnAFactory() {
  const { box, alice, bob, screenA, screenB, fid } = await net.factoryWithTwo();
  const madeAs: unknown[] = [];
  const engine = (at: typeof box, more: Partial<SentinelsDeps> = {}): Sentinels => {
    const s = new Sentinels({ store: at.store, dir: null, selfId: () => at.identity.peerId, notify: () => undefined, envFor: () => ({}), tickMs: 0, ...more });
    attachSentinel(at.session, s);
    net.cleanup(() => s.stopAll());
    return s;
  };
  const { places } = fakePlaces();
  box.store.dispatch({ type: 'projects', projects: [project('there-1', 'bob-api')] });
  const there = engine(box, {
    claude: fakeClaude(() => 'All 312 tests pass\n\nNothing to do.').claude,
    places: { ...places, projectChat: (id, title) => (madeAs.push(currentAsker()), places.projectChat(id, title)) },
    shell: async () => ({ exitCode: 0, output: 'private output', truncated: false, timedOut: false, ms: 1 }),
    as: (s, make) => runAsAsker(askerFor(s), make),
    unlocked: (id) => box.factory!.policy.unlocked!(id),
    scope: (member) => (member ? { kind: 'member', id: member, name: member } : 'nobody'),
    wake: { refusal: () => undefined, deliver: async () => 'm', wait: async () => ({ state: 'answered' }) },
    mayWake: (member) => (member === alice.identity.peerId ? undefined : 'a sentinel wakes only its owner’s own chats'),
  });
  serveFactorySentinels(box.session, box.store, there, box.factory!);
  const mirrorOf = (at: typeof alice) => {
    at.store.dispatch({ type: 'projects', projects: [project('api', 'bob-api')] });
    const m = startSentinelMirror({ store: at.store, sentinels: engine(at), call: (f, method, args) => at.machines.callFactory(f.slice(0, 16), method, args), home: null, notify: () => undefined });
    net.cleanup(() => m.stop());
    return m;
  };
  const mine = mirrorOf(alice);
  const theirs = mirrorOf(bob);
  await waitFor(() => Boolean(alice.store.getState().factories?.[0]?.sentinels), 10_000);
  return { box, alice, bob, screenA, screenB, fid, there, mine, theirs, madeAs };
}

describe('two members of a factory', () => {
  it('one’s sentinel runs there as theirs and comes back to them alone; shared, a follower gets the report and nothing else', async () => {
    const { box, alice, bob, screenA, screenB, fid, there, mine, theirs, madeAs } = await twoOnAFactory();

    // Made from Alice's app: it's on the factory, paused, and on her page in her own project.
    const made = await mine.createOn('build-box', draft, 'private');
    expect(made).toMatchObject({ paused: true, projectId: 'api', from: { mine: true, access: 'private' } });
    expect(there.need(made.id)).toMatchObject({ projectId: 'there-1', askedBy: { kind: 'member', id: alice.identity.peerId } });

    // It runs there on its own, as her; its report comes to her.
    there.start(there.pause(made.id, false).id, 'schedule');
    await waitFor(() => alice.store.getState().sentinel.runs[0]?.state === 'done', 10_000);
    expect(madeAs).toEqual([{ kind: 'member', id: alice.identity.peerId, name: 'Alice', sentinel: true }]);
    const run = alice.store.getState().sentinel.runs[0]!;
    expect(((await mine.call('sentinel.runGet', [run.id])) as { report: string }).report).toContain('312 tests');

    // Bob is told nothing of it, and can't reach it by its id, its name or its run.
    const seenByBob = (): string => JSON.stringify([screenB.store.getDomain().sentinel, bob.store.getState().sentinel, bob.store.getState().factories]);
    expect(seenByBob()).not.toContain('Nightly check');
    for (const [method, ...args] of [['sentinel.update', made.id, { name: 'x' }], ['sentinel.run', 'Nightly check'], ['sentinel.runGet', run.id], ['factory.follow', fid, made.id]] as const) await expect((screenB.call as (m: string, ...a: unknown[]) => Promise<unknown>)(method, ...args)).rejects.toThrow(/isn’t on this factory/);
    await expect(screenB.call('factory.access.set', fid, { kind: 'sentinel', id: made.id }, 'claimed')).rejects.toThrow(/isn’t on this factory/);

    // Nor by a sentinel of his own named like her run, an action button or a chained step that names hers.
    const his = await theirs.createOn('build-box', { name: run.id, steps: [] }, 'private');
    await expect(screenB.call('sentinel.runGet', run.id)).rejects.toThrow(/isn’t on this factory/);
    await expect(screenB.call('sentinel.update', his.id, { steps: [{ kind: 'trigger', sentinelId: made.id }] } as never)).rejects.toThrow(/no sentinel/);
    await expect(screenB.call('sentinel.update', his.id, { steps: [{ kind: 'chat', to: `${box.identity.peerId}/ws:her-chat`, text: 'hi' }] } as never)).rejects.toThrow(/only its owner’s own chats/);
    // An agent answering Bob reaches his, wherever he writes; one that answers nobody reaches none.
    const tools = (member?: string) => there.forRun('ws:her-chat', box.identity.peerId, member)!.tools;
    expect(tools(bob.identity.peerId).list()).not.toContain('Nightly check');
    expect(() => tools(bob.identity.peerId).get(made.id)).toThrow(/no sentinel/);
    expect(tools(alice.identity.peerId).list()).toContain('Nightly check');
    expect(tools().list()).toBe('No sentinels yet.');
    await theirs.call('sentinel.remove', [his.id]);

    // Shared: Bob may follow it. Until he does, it isn't on his page.
    await screenA.call('factory.access.set', fid, { kind: 'sentinel', id: made.id }, 'claimed');
    const listed = (): FactoryView['items'] => bob.store.getState().factories?.[0]?.items.filter((i) => i.item.kind === 'sentinel') ?? [];
    await waitFor(() => listed().length === 1, 10_000);
    expect(bob.store.getState().sentinel.items).toEqual([]);
    await screenB.call('factory.follow', fid, made.id);
    await waitFor(() => bob.store.getState().sentinel.runs.length === 1, 10_000);
    expect(bob.store.getState().sentinel.items[0]).toMatchObject({ name: 'Nightly check', from: { mine: false, owner: 'Alice' } });
    expect(((await theirs.call('sentinel.runGet', [run.id])) as { report: string }).report).toContain('312 tests');
    for (const secret of ['SECRET-PLAN', 'private.txt', 'private output']) expect(seenByBob()).not.toContain(secret);
    expect(JSON.stringify(await theirs.call('sentinel.runGet', [run.id]))).not.toContain('private output');
    await expect(theirs.call('sentinel.run', [made.id])).rejects.toThrow(/only they change it or run it/);
    await expect(screenB.call('sentinel.run', made.id)).rejects.toThrow(/another member’s/);

    // Private again: gone from Bob's.
    await screenA.call('factory.access.set', fid, { kind: 'sentinel', id: made.id }, 'private');
    await waitFor(() => bob.store.getState().sentinel.items.length === 0, 10_000);

    // Alice leaves: it stops, and never runs on her account again.
    await screenA.call('factory.members.setRole', fid, bob.identity.peerId, 'admin');
    box.factory!.remove(alice.identity.peerId);
    expect(there.need(made.id)).toMatchObject({ paused: true, askedBy: { id: bob.identity.peerId } });
  }, 120_000);

  it('unlocked, everyone there may change it and run it, on no person’s account; locked, only its owner', async () => {
    const { box, alice, bob, screenA, screenB, fid, there, mine, theirs, madeAs } = await twoOnAFactory();
    const aliceId = alice.identity.peerId;
    const made = await mine.createOn('build-box', draft, 'private');
    const secret = await mine.createOn('build-box', { ...draft, name: 'Her own' }, 'private');
    const runOnce = async (start: () => unknown): Promise<string> => {
      const before = there.runsOf(made.id).length;
      await start();
      await waitFor(() => there.runsOf(made.id).length > before && there.runsOf(made.id)[0]!.state === 'done', 10_000);
      return there.runsOf(made.id)[0]!.id;
    };
    const hers = await runOnce(() => mine.call('sentinel.run', [made.id]));
    expect(madeAs.at(-1)).toMatchObject({ id: aliceId });

    // Only she unlocks it, and not while it writes in a chat of hers.
    await expect(screenB.call('factory.access.set', fid, { kind: 'sentinel', id: made.id }, 'open')).rejects.toThrow(/isn’t on this factory/);
    await mine.call('sentinel.update', [made.id, { steps: [...draft.steps!, { kind: 'chat', name: 'Tell me', to: `${box.identity.peerId}/ws:hers`, text: 'hi' }] } as never]);
    await expect(mine.setLock(made.id, true)).rejects.toThrow(/“Tell me” in “Nightly check” writes in a chat of yours/);
    expect(there.need(made.id).team).toBeUndefined();
    await mine.call('sentinel.update', [made.id, { steps: draft.steps! } as never]);
    await mine.setLock(made.id, true);

    // Bob finds it among the team's, follows it, and has all of it: but not what it ran as hers.
    await screenB.call('factory.follow', fid, made.id);
    const his = () => theirs.find(made.id);
    await waitFor(() => his()?.from?.edit === true && bob.store.getState().sentinel.runs.length === 1, 10_000);
    expect(his()).toMatchObject({ from: { mine: false, edit: true, access: 'open', owner: 'Alice' }, steps: [{ prompt: 'Read the SECRET-PLAN' }, {}] });
    expect(JSON.stringify(await theirs.call('sentinel.runGet', [hers]))).not.toContain('private output');
    await expect(screenB.call('sentinel.runGet', hers)).rejects.toThrow(/locked/);
    expect(JSON.stringify([bob.store.getState().sentinel, bob.store.getState().factories])).not.toContain('Her own');

    // He changes it and runs it: as the sentinel itself, never as her or as him.
    await theirs.call('sentinel.update', [made.id, { name: 'Our check' }]);
    await waitFor(() => mine.find(made.id)?.name === 'Our check', 10_000);
    expect(mine.find(made.id)!.changedBy).toMatchObject({ name: 'Bob' });
    const ours = await runOnce(() => theirs.call('sentinel.run', [made.id]));
    expect(JSON.stringify(madeAs.at(-1))).toContain(`team:${made.id}`);
    expect(madeAs.at(-1)).not.toMatchObject({ id: aliceId });
    expect(JSON.stringify(await theirs.call('sentinel.runGet', [ours]))).toContain('private output');

    // Two at once: the one made from an older copy is refused, not lost or put over the other.
    const base = there.need(made.id).updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    await theirs.call('sentinel.update', [made.id, { notify: 'off' }]);
    await expect(screenA.call('sentinel.update', made.id, { name: 'Mine again', base })).rejects.toThrow(/Bob changed “Our check”/);
    expect(there.need(made.id)).toMatchObject({ name: 'Our check', notify: 'off' });

    // Not his: to delete it, to lock it, to put it back on her accounts, or to reach her locked one through it.
    await expect(theirs.call('sentinel.remove', [made.id])).rejects.toThrow(/another member’s/);
    await expect(screenB.call('factory.access.set', fid, { kind: 'sentinel', id: made.id }, 'private')).rejects.toThrow(/Only its owner locks/);
    await expect(theirs.call('sentinel.update', [made.id, { accounts: 'owner' }])).rejects.toThrow(/Lock “Our check” first/);
    await expect(theirs.call('sentinel.update', [made.id, { steps: [{ kind: 'trigger', sentinelId: secret.id }] }])).rejects.toThrow(new RegExp(`no sentinel ${secret.id}`));
    const inIt = there.forRun('ws:x', box.identity.peerId, bob.identity.peerId)!.tools;
    expect(inIt.list()).toContain('Our check');
    expect(inIt.list()).not.toContain('Her own');
    expect(() => inIt.remove(made.id)).toThrow(/only they delete/);
    // A copy he makes is his, on his own accounts.
    const copy = (await screenB.call('sentinel.duplicate', made.id)) as Sentinel;
    expect(there.need(copy.id)).toMatchObject({ askedBy: { id: bob.identity.peerId }, paused: true });
    // On the factory's accounts until he has looked at what others wrote.
    expect(there.need(copy.id).team).toBe(true);

    // Locked: he only follows it again, and what he had of its insides goes from his copy.
    await mine.setLock(made.id, false);
    await waitFor(() => his()?.from?.edit === false && !JSON.stringify(bob.store.getState().sentinel.items.find((x) => x.id === made.id)).includes('SECRET-PLAN'), 10_000);
    expect(JSON.stringify(await theirs.call('sentinel.runGet', [ours]))).not.toContain('private output');
    await expect(theirs.call('sentinel.update', [made.id, { name: 'x' }])).rejects.toThrow(/locked/);
    await expect(screenB.call('sentinel.update', made.id, { name: 'x' })).rejects.toThrow(/locked/);
    // He may have written what it does, so it isn't on her accounts again until she says so.
    await runOnce(() => mine.call('sentinel.run', [made.id]));
    expect(madeAs.at(-1)).not.toMatchObject({ id: aliceId });
    await mine.call('sentinel.update', [made.id, { accounts: 'owner' }]);
    await runOnce(() => mine.call('sentinel.run', [made.id]));
    expect(madeAs.at(-1)).toMatchObject({ id: aliceId });

    // She leaves while it's unlocked: it used nothing of hers, so it goes on, an admin's to look after.
    await mine.call('sentinel.pause', [made.id, false]);
    await mine.setLock(made.id, true);
    await screenA.call('factory.members.setRole', fid, bob.identity.peerId, 'admin');
    box.factory!.remove(aliceId);
    expect(there.need(made.id)).toMatchObject({ paused: false, team: true, askedBy: { id: bob.identity.peerId } });
    expect(box.factory!.policy.unlocked!(made.id)).toBe(true);
    expect(there.need(secret.id)).toMatchObject({ paused: true });
  }, 120_000);
});

describe('what an admin may do with a member’s sentinel', () => {
  const call = (method: string, ...args: unknown[]) => sentinelRefuses({ method, args, peer: 'admin', admin: true }, { id: 'sn_1', owner: 'alice', access: 'private' });
  it('pause it, stop it or delete it; never turn it on, change it or run it on her account', () => {
    for (const ok of [call('sentinel.pause', 'sn_1', true), call('sentinel.stop', 'run_1'), call('sentinel.remove', 'sn_1')]) expect(ok).toBeUndefined();
    for (const no of [call('sentinel.pause', 'sn_1', false), call('sentinel.update', 'sn_1', {}), call('sentinel.run', 'sn_1'), call('sentinel.runGet', 'run_1')]) expect(no).toBeTruthy();
  });
});

describe('a copy after the factory was out of reach', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const FID = 'f'.repeat(64);
  const at = Date.UTC(2026, 11, 20);
  const run = (n: number): RunSummary => ({ id: `run_${n}`, sentinelId: 'sn_1', by: 'schedule', trigger: { kind: 'schedule', summary: 'Every hour' }, state: n % 5 ? 'done' : 'failed', startedAt: at + n * 3_600_000, endedAt: at + n * 3_600_000 + 1000, headline: `Run ${n}`, steps: [], tasks: [] });
  const line = (n: number): MetricLine => ({ at: at + n * 3_600_000, runId: `run_${n}`, value: n });
  const sentinel = { id: 'sn_1', name: 'Hourly', icon: 'eye', trigger: { kind: 'manual' }, steps: [], access: 'look', limits: { minutes: 30, pauseAfter: 3 }, notify: 'mac', paused: false, failures: 0, createdAt: at, updatedAt: at } as Sentinel;

  function setup() {
    const dir = mkdtempSync(path.join(tmpdir(), 'mirror-'));
    dirs.push(dir);
    const has = { runs: [] as number[], breakAfter: Infinity };
    const asked: string[] = [];
    const call = async (_f: string, method: string, args: readonly unknown[]): Promise<unknown> => {
      asked.push(method);
      if (asked.length > has.breakAfter) throw new Error('The link dropped');
      const runs = has.runs.map(run);
      if (method === 'sentinel.syncList') return { v: 1, items: [{ sentinel, mine: true, owner: 'Me', access: 'private', runs: runs.map((r) => [r.id, runStamp(r)] as const), metrics: [['count', line(has.runs.at(-1)!).at]] } satisfies SyncEntryOf] };
      if (method === 'sentinel.syncRuns') return runs.filter((r) => (args[0] as string[]).includes(r.id)).map((r) => ({ run: r, report: `Report ${r.id}` }));
      return { metric: { name: 'count', label: 'Count', unit: 'count', better: 'none', kind: 'number', sentinelId: 'sn_1', points: [] } as MetricSeries, lines: has.runs.map(line).filter((l) => args[2] === undefined || l.at >= (args[2] as number)) };
    };
    const notices: NoticeEvent[] = [];
    const actions: SentinelAction[] = [];
    let rev = 0;
    const view = { online: true };
    const make = () => new SentinelMirror({ dir, factories: () => [{ id: FID, name: 'lucebox', online: view.online, sentinels: { rev: String(rev) } } as FactoryView], call, projects: () => [], own: () => false, dispatch: (a) => void actions.push(a), showAll: () => undefined, outputsChanged: () => undefined, notify: (e) => void notices.push(e), now: () => at + 400 * 3_600_000 });
    return { has, asked, notices, view, make, moved: () => ++rev };
  }
  const span = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('takes each run and each number once, also when the link drops halfway, and tells it in one line', async () => {
    const t = setup();
    t.has.runs = span(1, 40);
    const first = t.make();
    first.look();
    await first.sync(FID);
    expect(t.notices).toEqual([]);
    first.stop();

    // A week later: 60 more ran there, the factory let the oldest go, and the link drops in the middle.
    t.has.runs = span(21, 100);
    t.moved();
    const again = t.make();
    again.look();
    t.asked.length = 0;
    t.has.breakAfter = 2;
    await again.sync(FID).catch(() => undefined);
    t.has.breakAfter = Infinity;
    await again.sync(FID);
    await again.sync(FID);
    expect(((await again.call('sentinel.runs', ['sn_1'])) as RunSummary[]).map((r) => r.id)).toEqual(span(21, 100).reverse().map((n) => `run_${n}`));
    // The factory forgot runs 1 to 20; their numbers stay here.
    expect(again.metricRead('sn_1', 'count').lines.map((l) => l.runId)).toEqual(span(1, 100).map((n) => `run_${n}`));
    expect(t.notices).toHaveLength(1);
    expect(t.notices[0]!.body).toContain('12 failed');

    // Offline, the reports are still here to read, and a change says it can't be made.
    t.view.online = false;
    expect(((await again.call('sentinel.runGet', ['run_100'])) as { report: string }).report).toBe('Report run_100');
    await expect(again.call('sentinel.pause', ['sn_1', true])).rejects.toThrow(/can’t be reached/);
    again.stop();
  });
});
