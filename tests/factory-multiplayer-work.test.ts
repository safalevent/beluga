import { describe, expect, it } from 'vitest';
import type { AskedBy } from '../src/shared/asked-by.js';
import { type FactoryView, isMineOn } from '../src/shared/factory.js';
import { NOT_HERE, NOT_YOURS } from '../src/factory/access.js';
import { dispatchCall } from '../src/daemon/dispatch.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * Three members on one factory (BLG-1670): Alice its admin, Bob by invite, Carol by a request an
 * admin approves. Each sees their own work as Mine and the others' as Others'; Open, Claimed and
 * Private hold both ways with Knock; presence is live; a member who leaves or is removed is cut off,
 * their work handed to an admin, and their next call refused.
 */

const net = useFactoryNet();
const WA = 'wt-aaaaaaaa-aaa';
const WB = 'wt-bbbbbbbb-bbb';
const WC = 'wt-cccccccc-ccc';

type Install = Awaited<ReturnType<typeof net.install>>;

async function factoryWithThree() {
  const box = await net.install('build-box', { factory: true });
  const alice = await net.install('Alice');
  const bob = await net.install('Bob');
  const carol = await net.install('Carol');
  const fid = box.machines.factoryAbout().id;
  await alice.machines.joinFactory((await box.factory!.invite()).link);
  await bob.machines.joinFactory((await box.factory!.invite()).code);
  return { box, alice, bob, carol, fid };
}

const peer = (app: Install): string => app.identity.peerId;
const fidOf = (app: Install): string => app.machines.factories()[0]!.cert.device;
const viewOf = (app: Install): FactoryView | undefined => app.store.getState().factories.find((f) => f.name === 'build-box');
const call = (app: Install, method: string, ...rest: unknown[]) => app.machines.callFactory(fidOf(app).slice(0, 16), method, [fidOf(app), ...rest]);
const refusal = (p: Promise<unknown>): Promise<string> => p.then(() => 'allowed', (err: unknown) => (err instanceof Error ? err.message : String(err)));

function putWork(box: Install, work: ReadonlyArray<{ id: string; name: string; by: Install }>): void {
  const ws = work.map((w) => {
    const askedBy: AskedBy = { kind: 'member', id: peer(w.by), name: w.by.name };
    return { id: w.id, name: w.name, kind: 'worktree', askedBy, path: `/tmp/${w.id}`, projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false };
  });
  box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: ws }] } as never);
}

const itemIds = (app: Install): string[] => (viewOf(app)?.items ?? []).map((i) => i.item.id);

describe('three members on one factory', () => {
  it('joins by invite and by request, sorts Mine and Others’, holds Open/Claimed/Private with Knock both ways, and shows presence', async () => {
    const { box, alice, bob, carol } = await factoryWithThree();

    // Carol asks with a request link: she waits until an admin (Alice, from her app) lets her in.
    const request = await box.factory!.invite({ kind: 'request' });
    const first = await carol.machines.joinFactory(request.link);
    expect(first.kind).toBe('waiting');
    expect(box.factory!.members.get(peer(carol))).toBeUndefined();
    await alice.machines.refreshFactories();
    await waitFor(() => (viewOf(alice)?.requests ?? []).some((r) => r.peerId === peer(carol)), 10_000);
    // A member who isn't an admin can't approve.
    expect(await refusal(call(bob, 'factory.requests.approve', peer(carol)))).toMatch(/admin/i);
    await call(alice, 'factory.requests.approve', peer(carol));
    expect(box.factory!.members.get(peer(carol))?.role).toBe('member');
    expect((await carol.machines.joinFactory(request.link)).kind).not.toBe('waiting');

    // Each one's work on the factory.
    putWork(box, [
      { id: WA, name: 'Fix the login', by: alice },
      { id: WB, name: 'Add search', by: bob },
      { id: WC, name: 'Tidy the docs', by: carol },
    ]);
    await Promise.all([alice, bob, carol].map((a) => a.machines.refreshFactories()));
    for (const app of [alice, bob, carol]) await waitFor(() => itemIds(app).length === 3, 10_000);

    // Mine and Others': each sees their own as theirs, the others' as someone else's.
    for (const [app, own] of [[alice, WA], [bob, WB], [carol, WC]] as const) {
      const v = viewOf(app)!;
      expect(v.you.peerId).toBe(peer(app));
      const mine = v.items.filter((i) => isMineOn(v, i.owned.owner)).map((i) => i.item.id);
      expect(mine).toEqual([own]);
    }

    // Presence: all three are linked now, so each shows online to the others.
    await waitFor(() => (viewOf(bob)?.members ?? []).filter((m) => m.online).length === 3, 10_000);
    expect(viewOf(bob)!.members.map((m) => m.name).sort()).toEqual(['Alice', 'Bob', 'Carol']);

    // Open: anyone may post; only the owner (or an admin) does owner things.
    const pol = box.factory!.policy;
    expect(pol.refuses(peer(carol), 'session.submit', [`ws:${WB}`, 'hi'])).toBeUndefined();
    expect(pol.refuses(peer(carol), 'session.rename', [`ws:${WB}`, 'x'])).toBe(NOT_YOURS);
    expect(pol.refuses(peer(bob), 'session.rename', [`ws:${WB}`, 'x'])).toBeUndefined();
    expect(pol.refuses(peer(alice), 'session.rename', [`ws:${WB}`, 'x'])).toBeUndefined();
    // Not the owner: can't change access on someone else's.
    expect(await refusal(call(carol, 'factory.access.set', { kind: 'worktree', id: WB }, 'private'))).toMatch(/owner|another member/);

    // Claimed: Bob claims his; Carol can't post, knocks, Bob lets her in.
    await call(bob, 'factory.access.set', { kind: 'worktree', id: WB }, 'claimed');
    expect(pol.refuses(peer(carol), 'session.submit', [`ws:${WB}`, 'hi'])).toBe(NOT_YOURS);
    await call(carol, 'factory.knock', { kind: 'worktree', id: WB });
    await waitFor(() => (viewOf(bob)?.knocks ?? []).some((k) => k.from === peer(carol) && k.item.id === WB), 10_000);
    // The knock reaches Bob (its owner) and admins, not another member.
    expect(box.factory!.access.knocks(box.store.getState(), peer(alice), false)).toEqual([]);
    expect(await refusal(call(carol, 'factory.knock.answer', { kind: 'worktree', id: WB }, peer(carol), true))).toMatch(/owner|another member/);
    await call(bob, 'factory.knock.answer', { kind: 'worktree', id: WB }, peer(carol), true);
    expect(pol.refuses(peer(carol), 'session.submit', [`ws:${WB}`, 'hi'])).toBeUndefined();

    // The other way: Carol claims hers; Bob knocks, Carol says Not Now; Bob stays out.
    await call(carol, 'factory.claim', { kind: 'worktree', id: WC });
    await call(bob, 'factory.knock', { kind: 'worktree', id: WC });
    await waitFor(() => (viewOf(carol)?.knocks ?? []).some((k) => k.from === peer(bob)), 10_000);
    await call(carol, 'factory.knock.answer', { kind: 'worktree', id: WC }, peer(bob), false);
    expect(pol.refuses(peer(bob), 'session.submit', [`ws:${WC}`, 'hi'])).toBe(NOT_YOURS);
    // Bob can't claim it from her.
    expect(await refusal(call(bob, 'factory.claim', { kind: 'worktree', id: WC }))).toMatch(/Someone else owns that/);

    // Private: Alice makes hers private; Bob and Carol no longer see it, nor reach it; Alice still does.
    await call(alice, 'factory.access.set', { kind: 'worktree', id: WA }, 'private');
    await waitFor(() => !itemIds(bob).includes(WA) && !itemIds(carol).includes(WA), 10_000);
    expect(pol.refuses(peer(bob), 'session.submit', [`ws:${WA}`, 'hi'])).toBe(NOT_HERE);
    expect(await refusal(call(carol, 'factory.knock', { kind: 'worktree', id: WA }))).toMatch(/isn’t on this factory/);
    expect(itemIds(alice)).toContain(WA);
    // An admin sees a member's private item: Bob makes his private, Alice (admin) still sees it, Carol (let in) too.
    await call(bob, 'factory.access.set', { kind: 'worktree', id: WB }, 'private');
    await alice.machines.refreshFactories();
    await waitFor(() => itemIds(alice).includes(WB) && itemIds(carol).includes(WB), 10_000);

    // Presence goes when a member's computer goes off.
    await carol.stop();
    await waitFor(() => (viewOf(bob)?.members ?? []).find((m) => m.peerId === peer(carol))?.online === false, 15_000);
  }, 180_000);

  it('a member who leaves, and one who is removed, are cut off: their work goes to an admin and their next call is refused', async () => {
    const { box, alice, bob, carol, fid } = await factoryWithThree();
    await carol.machines.joinFactory((await box.factory!.invite()).link);
    putWork(box, [
      { id: WA, name: 'Fix the login', by: alice },
      { id: WB, name: 'Add search', by: bob },
      { id: WC, name: 'Tidy the docs', by: carol },
    ]);
    await Promise.all([alice, bob, carol].map((a) => a.machines.refreshFactories()));
    await call(bob, 'factory.access.set', { kind: 'worktree', id: WB }, 'private');
    await call(carol, 'factory.access.set', { kind: 'worktree', id: WC }, 'private');
    // Alice lets Bob in on hers.
    await call(alice, 'factory.access.set', { kind: 'worktree', id: WA }, 'claimed', [peer(bob)]);

    // Bob leaves from his app: the factory hears it, his link closes, his Private work goes to an admin, Claimed.
    await dispatchCall(bob.session as never, 'test', 'factory.leave', [fidOf(bob)]);
    expect(bob.machines.factories()).toEqual([]);
    await waitFor(() => box.factory!.members.get(peer(bob)) === undefined, 10_000);
    const wb = box.factory!.access.owned({ id: WB, askedBy: { kind: 'member', id: peer(bob), name: 'Bob' } as never });
    expect(wb.owner).toBe(peer(alice));
    expect(wb.access).toBe('claimed');
    expect(box.factory!.access.owned({ id: WA, askedBy: { kind: 'member', id: peer(alice), name: 'Alice' } as never }).letIn).toEqual([]);
    expect(box.factory!.policy.refuses(peer(bob), 'session.submit', [`ws:${WA}`, 'hi'])).toMatch(/no longer a member/);

    // Alice removes Carol: her link closes and her next call is refused.
    expect(await refusal(call(alice, 'factory.members.remove', peer(carol)))).toBe('allowed');
    expect(box.factory!.members.get(peer(carol))).toBeUndefined();
    const wc = box.factory!.access.owned({ id: WC, askedBy: { kind: 'member', id: peer(carol), name: 'Carol' } as never });
    expect(wc).toMatchObject({ owner: peer(alice), access: 'claimed' });
    // Her app still has the factory in its book; the factory refuses her.
    const next = await refusal(Promise.race([call(carol, 'factory.knock', { kind: 'worktree', id: WA }), new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 20_000))]));
    expect(next).toBe('You are no longer a member of this factory.');
    // And dialing again: the factory's firewall no longer lets her devices in.
    const again = await refusal(Promise.race([call(carol, 'factory.knock', { kind: 'worktree', id: WA }), new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 30_000))]));
    expect(again).toBe('You are no longer a member of this factory.');
    expect(box.factory!.policy.refuses(peer(carol), 'factory.knock', [fid])).toMatch(/no longer a member/);
    // Alice is still in.
    expect(await refusal(call(alice, 'factory.knock', { kind: 'worktree', id: WA }))).toBe('allowed');
  }, 180_000);
});
