import type { BodyInput, BodyOf } from '../protocol.js';
import type { Accepted, Mesh } from '../net/mesh/mesh.js';
import { NOBODY_WAITING } from '../net/mesh/pairing.js';
import type { NoticeEvent } from './notify.js';
import type { Store } from './store.js';

/**
 * Friend requests between people in the same room (BLG-202): rooms fold into friends. "Add as
 * friend" on someone in your room makes a one-time friend invitation only they may use and sends
 * it to them over the room; their Beluga shows "kay wants to add you as a friend" (on the Mac and
 * on the phone, as something that needs them), and Accept uses the invitation, pairing your Macs
 * on the Beluga network. The link never reaches the shared state: it's kept here, per store.
 */

/** What a friend request needs from the session it travels through. */
export interface OfferHost {
  readonly store: Store;
  send(body: BodyInput, opts: { to?: string }): boolean;
  notify?(event: NoticeEvent): void;
}

/** How long a friend request sent in a room lasts (its invitation's link). */
export const OFFER_TTL_MS = 24 * 60 * 60_000;

/**
 * A request you got: its invitation link (a secret, never in the shared state), and how it came:
 * over the network (`net`), passed on by a friend (`viaPeer`), else over the room.
 */
interface Kept {
  readonly link: string;
  readonly expiresAt: number;
  readonly net?: boolean;
  readonly viaPeer?: string;
}

/** Requests you got, by who sent them. */
const links = new WeakMap<Store, Map<string, Kept>>();
const linksOf = (store: Store): Map<string, Kept> => {
  let map = links.get(store);
  if (!map) links.set(store, (map = new Map()));
  return map;
};

const nameIn = (store: Store, peerId: string): string => store.getState().peers.find((p) => p.peerId === peerId)?.name ?? 'Someone';

const isFriend = (store: Store, peerId: string): boolean => store.getState().network.friends.some((f) => f.peerId === peerId);

/** Ask someone in your room to be friends: → their name. */
export async function sendFriendOffer(host: OfferHost, mesh: Pick<Mesh, 'createInvite' | 'cancelInvite'>, peerId: string): Promise<{ name: string }> {
  const state = host.store.getState();
  const peer = state.peers.find((p) => p.peerId === peerId);
  if (!peer) throw new Error('They aren’t in this room any more');
  if (peerId === state.self?.peerId) throw new Error('That’s you');
  // Guests came with a project link: they only reach what they were invited to.
  if (peer.guest || state.guests[peerId]) throw new Error(`${peer.name} came in with a project link. Send them a friend link instead`);
  if (isFriend(host.store, peerId)) throw new Error(`${peer.name} is already your friend`);
  const invite = await mesh.createInvite({ ttlMs: OFFER_TTL_MS, for: peerId });
  if (!host.send({ kind: 'friend_offer', link: invite.link, expiresAt: invite.expiresAt }, { to: peerId })) {
    await mesh.cancelInvite(invite.id).catch(() => undefined);
    throw new Error(`Couldn’t reach ${peer.name} in the room. Try again in a moment`);
  }
  host.store.dispatch({ type: 'net_offer', offer: { peerId, name: peer.name.slice(0, 64), dir: 'out', at: Date.now(), expiresAt: invite.expiresAt } });
  return { name: peer.name };
}

/** Someone in the room sent you a friend request: keep its link here, show it, and tell you. `mesh`: to answer it at once if they're still your friend here. */
export function receiveFriendOffer(host: OfferHost, from: string, body: BodyOf<'friend_offer'>, mesh?: Pick<Mesh, 'accept'>): void {
  keepFriendOffer(host, { from, name: nameIn(host.store, from), link: body.link, expiresAt: body.expiresAt }, mesh);
}

/** A friend request that came in, and where from. */
export interface FriendAskIn {
  readonly from: string;
  readonly name: string;
  readonly link: string;
  readonly expiresAt: number;
  /** A team you're on with them (BLG-510), said as its repo. */
  readonly via?: string;
  /** Passed on by this friend of yours (friends of friends, BLG-1042): their name and id. */
  readonly friend?: { readonly peerId: string; readonly name: string };
  /** It came over the network (BLG-1041), so Not Now can be said back. */
  readonly net?: boolean;
}

/**
 * A friend request to keep and show (from your room; with `via`, from someone on a team you're on,
 * passed on by your teammates: BLG-510; with `friend`, a friend of a friend's, passed on by your
 * friend: BLG-1042). Accept is the same every way (answerFriendOffer): the invitation only pairs
 * with them, so it's only added if you say yes.
 *
 * From someone who's still your friend here (they removed you; removing is one-sided): their Mac
 * no longer counts you, and dropping it would leave them on Asked for a day (BLG-1040). With the
 * network (`mesh`), it's accepted at once: you were friends already, and now you are both ways again.
 */
export function keepFriendOffer(host: Pick<OfferHost, 'store' | 'notify'>, ask: FriendAskIn, mesh?: Pick<Mesh, 'accept'>): void {
  const { from, link, expiresAt } = ask;
  const state = host.store.getState();
  if (from === state.self?.peerId || from === state.selfId || expiresAt <= Date.now()) return;
  if (isFriend(host.store, from)) {
    void mesh?.accept(link, { from }).catch(() => undefined);
    return;
  }
  // You asked them too: both of you said yes, so their request is taken at once (BLG-1290). This is
  // also how Accept finishes when the request you accepted had gone stale: you ask back, and their
  // Mac takes your request without a second click. If pairing fails, it's shown as usual.
  if (mesh && askedThem(host.store, from)) {
    void mesh.accept(link, { from }).then(
      () => host.store.dispatch({ type: 'net_offer_gone', peerId: from, dir: 'out' }),
      () => showFriendOffer(host, ask),
    );
    return;
  }
  showFriendOffer(host, ask);
}

/** You sent them a friend request that's still out. */
const askedThem = (store: Store, peerId: string): boolean => (store.getState().network.offers ?? []).some((o) => o.peerId === peerId && o.dir === 'out' && o.expiresAt > Date.now());

/** Keep a friend request's link and show it (with a notice the first time). */
function showFriendOffer(host: Pick<OfferHost, 'store' | 'notify'>, ask: FriendAskIn): void {
  const { from, link, expiresAt, via, friend } = ask;
  const name = ask.name.slice(0, 64) || 'Someone';
  const map = linksOf(host.store);
  const fresh = !map.has(from);
  map.set(from, { link, expiresAt, ...(ask.net || friend ? { net: true } : {}), ...(friend ? { viaPeer: friend.peerId } : {}) });
  const through = friend ? `a friend of ${friend.name.slice(0, 64)}` : undefined;
  host.store.dispatch({ type: 'net_offer', offer: { peerId: from, name, dir: 'in', at: Date.now(), expiresAt, ...(via ? { via: via.slice(0, 200) } : {}), ...(through ? { through } : {}) } });
  const title = via ? `${name} from the ${via} team wants to add you as a friend` : through ? `${name}, ${through}, wants to add you as a friend` : `${name} wants to add you as a friend`;
  if (fresh) host.notify?.({ kind: 'needsYou', tag: 'invited', title, body: 'Accept to talk, share and ask each other’s agents over the Beluga network', need: `friend:${from}`, key: `friend-offer:${from}:${expiresAt}` });
}

/** Someone you asked over the network said not now: you're no longer waiting on them. */
export function friendOfferDeclined(store: Store, peerId: string): void {
  if (store.getState().network.offers?.some((o) => o.peerId === peerId && o.dir === 'out')) store.dispatch({ type: 'net_offer_gone', peerId, dir: 'out' });
}

/**
 * Ask anyone to be friends (BLG-1041): someone in your room over the room, else someone you share a
 * channel with over the network, at once or (`waiting`, BLG-1080) the next time you're both online.
 * → their name.
 */
export async function askFriend(host: OfferHost, mesh: Pick<Mesh, 'createInvite' | 'cancelInvite' | 'asks' | 'nameFor'>, peerId: string): Promise<{ name: string; waiting?: true }> {
  const state = host.store.getState();
  const inRoom = state.peers.some((p) => p.peerId === peerId && !p.guest) && !state.guests[peerId];
  if (inRoom) return sendFriendOffer(host, mesh, peerId);
  const name = mesh.nameFor(peerId);
  if (isFriend(host.store, peerId)) throw new Error(`${name} is already your friend`);
  const { expiresAt, waiting } = await mesh.asks.ask(peerId);
  host.store.dispatch({ type: 'net_offer', offer: { peerId, name: name.slice(0, 64), dir: 'out', at: Date.now(), expiresAt, ...(waiting ? { waiting } : {}) } });
  return { name, ...(waiting ? { waiting } : {}) };
}

/** Ask a friend of a friend, passed on by that friend (BLG-1042). → their name. */
export async function askFriendThrough(host: Pick<OfferHost, 'store'>, mesh: Pick<Mesh, 'asks' | 'nameFor'>, peerId: string, via: string, name: string): Promise<{ name: string }> {
  const { expiresAt } = await mesh.asks.askThrough(peerId, via, name);
  host.store.dispatch({ type: 'net_offer', offer: { peerId, name: name.slice(0, 64), dir: 'out', at: Date.now(), expiresAt, through: `a friend of ${mesh.nameFor(via).slice(0, 64)}` } });
  return { name };
}

/**
 * Accept (you're friends once your Macs pair) or turn down someone's friend request. Not Now to one
 * that came over the network is said back (when they, or the friend who passed it on, are online).
 */
export async function answerFriendOffer(host: OfferHost, mesh: AnswerMesh | undefined, from: string, accept: boolean): Promise<Answered | undefined> {
  const map = linksOf(host.store);
  const offer = map.get(from);
  const gone = (): void => {
    map.delete(from);
    host.store.dispatch({ type: 'net_offer_gone', peerId: from, dir: 'in' });
  };
  if (!accept) {
    if (offer?.net) mesh?.asks.decline(from, offer.viaPeer);
    return void gone();
  }
  if (!mesh) throw new Error('Turn on talking with friends first');
  if (!offer || offer.expiresAt <= Date.now()) {
    // Lost (Beluga restarted since it came) or run out: you said yes, so ask them back.
    gone();
    return askBack(host, mesh, from, offer ? 'expired' : 'gone');
  }
  try {
    const result = await mesh.accept(offer.link, { from });
    gone();
    return result;
  } catch (err) {
    // Their Mac no longer waits for that invitation (it restarted, or the request is from an
    // earlier Beluga of theirs): it can't be used any more. Ask them back instead (BLG-1290).
    if (!(err instanceof Error) || err.message !== NOBODY_WAITING) throw err;
    gone();
    return askBack(host, mesh, from, 'stale');
  }
}

/** What answering a friend request needs from the network. */
type AnswerMesh = Pick<Mesh, 'accept' | 'asks' | 'createInvite' | 'cancelInvite' | 'nameFor'>;

/** A request you accepted that could no longer be used, so yours went to them instead. */
export interface AskedBack {
  readonly kind: 'asked_back';
  readonly peerId: string;
  readonly name: string;
  /** They're offline: yours goes the next time you're both online. */
  readonly waiting?: true;
}

/** What Accept did: you're friends (or in the group), or your own request went back to them. */
export type Answered = Accepted | AskedBack;

/**
 * Their request can't be used, but you said yes: send them yours. Their Mac takes it at once if
 * they still wait on you (keepFriendOffer), so the friendship finishes without them clicking again.
 */
async function askBack(host: OfferHost, mesh: AnswerMesh, from: string, why: 'gone' | 'expired' | 'stale'): Promise<AskedBack> {
  try {
    const { name, waiting } = await askFriend(host, mesh, from);
    return { kind: 'asked_back', peerId: from, name, ...(waiting ? { waiting } : {}) };
  } catch (err) {
    const reason = why === 'expired' ? 'That friend request expired' : why === 'gone' ? 'That friend request is gone' : 'That friend request can’t be used any more';
    throw new Error(`${reason}, and your own couldn’t go to them (${err instanceof Error ? err.message : String(err)}). Use Add as Friend when they’re around`);
  }
}
