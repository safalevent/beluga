import type { NeedsYou } from '../companion/protocol.js';
import { type FactoryNews, type FactoryView, meOn, pickUpNeedId } from '../shared/factory.js';
import { healthNeedId } from '../shared/factory-health.js';

/**
 * What waits for you on the factories you're in, as NeedsYou items (BLG-1569), on the Mac and the
 * phone: a knock on an item of yours (Allow / Not Now), someone asking to join (admins), and a
 * question or approval in a member's item while they're away (admins). Each button calls the factory
 * method on your own Beluga, which passes it to the factory as you. Pure: the factories' views only.
 * BLG-1543: also a followed sentinel's result, a question your own unattended work parked, and for
 * admins a health notice (disk, a runner down): each with Got It. BLG-1617: your work it ran while you
 * were away, Ready to pick up (Continue Here / Not Now).
 */

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** `quiet`: a result not to show (its sentinel notifies nobody), which an older factory still sends. */
export function factoryNeeds(factories: readonly FactoryView[] | undefined, quiet: (n: FactoryNews) => boolean = () => false): NeedsYou[] {
  return (factories ?? []).flatMap((f) => {
    const nameOf = (peer: string): string => f.members.find((m) => m.peerId === peer)?.name ?? 'A member';
    const titleOf = (id: string): string => f.items.find((i) => i.item.id === id)?.title ?? 'one of your chats';
    const knocks = f.knocks.map(
      (k): NeedsYou => ({
        id: `factory-knock:${f.id.slice(0, 16)}:${k.item.id}:${k.from}`,
        kind: 'request',
        title: clip(`${nameOf(k.from)} knocks on ${titleOf(k.item.id)}`, 500),
        detail: clip(`On ${f.name}. Allow lets them work on it with you.`, 2000),
        from: clip(nameOf(k.from), 100),
        askedAt: k.at,
        actions: [
          { label: 'Allow', tone: 'main', method: 'factory.knock.answer', args: [f.id, k.item, k.from, true] },
          { label: 'Not Now', tone: 'danger', method: 'factory.knock.answer', args: [f.id, k.item, k.from, false] },
        ],
      }),
    );
    const requests = f.requests.map(
      (r): NeedsYou => ({
        id: `factory-join:${f.id.slice(0, 16)}:${r.peerId}`,
        kind: 'request',
        title: clip(`${r.name} asks to join ${f.name}`, 500),
        detail: 'Approve makes them a member: they see and work on its open chats and worktrees.',
        from: clip(r.name, 100),
        askedAt: r.at,
        actions: [
          { label: 'Approve', tone: 'main', method: 'factory.requests.approve', args: [f.id, r.peerId] },
          { label: 'Decline', tone: 'danger', method: 'factory.requests.decline', args: [f.id, r.peerId] },
        ],
      }),
    );
    const waiting = (f.waiting ?? []).map((w): NeedsYou => {
      const id = `factory-waits:${f.id.slice(0, 16)}:${w.item.id}`;
      return {
        id,
        kind: 'confirm',
        title: clip(`Waits for ${nameOf(w.owner)}: ${w.title}`, 500),
        detail: clip(`In ${w.in} on ${f.name}. ${nameOf(w.owner)} has been away a while.`, 2000),
        from: clip(f.name, 100),
        actions: [{ label: 'Not Now', tone: 'plain', method: 'needs.dismiss', args: [id] }],
      };
    });
    return [...knocks, ...requests, ...waiting, ...pickUp(f), ...parked(f), ...news(f, quiet), ...health(f)];
  });
}

const gotIt = (id: string): NeedsYou['actions'] => [{ label: 'Got It', tone: 'main', method: 'needs.dismiss', args: [id] }];

/**
 * Ready to pick up (BLG-1617): your work the factory ran while you were away. Continue Here brings it
 * to this computer with Continue On (once its turn ends, while its agent is at work); Not Now hides
 * this card here, and it stays on the factory.
 */
function pickUp(f: FactoryView): NeedsYou[] {
  return (f.pickUp ?? []).map((p): NeedsYou => {
    const id = pickUpNeedId(f.id, p);
    return {
      id,
      kind: 'confirm',
      title: 'Ready to pick up',
      detail: clip(p.running ? `“${p.title}” is still running on ${f.name}. Continue Here brings it here once this turn ends.` : `“${p.title}” ran on ${f.name} while you were away. Bring it here to continue yourself.`, 2000),
      from: clip(f.name, 100),
      askedAt: p.at,
      actions: [
        { label: 'Continue Here', tone: 'main', method: 'factory.pickUp', args: [f.id, p.item.id] },
        { label: 'Not Now', tone: 'danger', method: 'needs.dismiss', args: [id] },
      ],
    };
  });
}

/** Your own unattended work that parked a question: Waiting for you. */
function parked(f: FactoryView): NeedsYou[] {
  const me = meOn(f);
  if (!me) return [];
  return f.queue
    .filter((q) => q.state === 'waiting' && q.owner === me)
    .map((q) => {
      const id = `factory-parked:${f.id.slice(0, 16)}:${q.id}`;
      return { id, kind: 'confirm', title: clip(`Waits for you: ${q.what}`, 500), detail: clip(`On ${f.name}. ${q.why ?? 'It stopped at a question only you can answer.'}`, 2000), from: clip(f.name, 100), askedAt: q.at, actions: gotIt(id) };
    });
}

/**
 * Results of the factory's sentinels you follow (the five newest). Of a sentinel's good runs only the
 * latest, so a frequent one doesn't pile up; every failure stays.
 */
function news(f: FactoryView, quiet: (n: FactoryNews) => boolean): NeedsYou[] {
  const all = (f.news ?? []).filter((n) => !quiet(n));
  const shown = all.filter((n, i) => !n.ok || all.findIndex((x) => x.ok && x.sentinel === n.sentinel) === i);
  return shown.slice(0, 5).map((n) => {
    const id = `factory-news:${f.id.slice(0, 16)}:${n.id}`;
    return { id, kind: 'news', title: clip(n.title, 500), detail: clip(n.body, 2000), from: clip(f.name, 100), askedAt: n.at, actions: gotIt(id) };
  });
}

/** Admins: the factory isn't well (its disk, a runner down). */
function health(f: FactoryView): NeedsYou[] {
  if (f.you.role !== 'admin' || !f.health || f.health.level === 'ok') return [];
  // No time on it: `at` is the last check, not when it began.
  const id = healthNeedId(f.id, f.health);
  return [{ id, kind: 'confirm', title: clip(`${f.name}: ${f.health.line}`, 500), detail: `Fix it on ${clip(f.name, 80)}’s page, in the Factories section of Beluga.`, from: clip(f.name, 100), actions: gotIt(id) }];
}
