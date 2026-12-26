import type { FriendView, GroupView, NetworkState } from '@beluga/net/mesh/views.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { plainFileError } from '@beluga/shared/file-gone.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { dmId, groupId } from './net-model.js';
import { getPrefs, setPrefs } from '../lib/prefs.js';
import { showPanelTab } from '../lib/panel.js';

/** The Beluga network as the shared state has it. */
export const useNetwork = (): NetworkState => useApp((st) => st.network);

export const useFriend = (peerId: string | undefined): FriendView | undefined => useApp((st) => (peerId ? st.network.friends.find((f) => f.peerId === peerId) : undefined));

export const useGroup = (id: string | undefined): GroupView | undefined => useApp((st) => (id ? st.network.groups.find((g) => g.id === id) : undefined));

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Run an API call whose failure this screen shows itself (in a sheet, under a field): the
 * client's generic "Something went wrong" toast is taken back so it isn't said twice.
 */
export async function quietly<T>(client: SocketClient, call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    const toast = client.store.getState().toast;
    if (toast && toast.text.includes(plainFileError(err).slice(0, 60))) client.store.dispatch({ type: 'toast_clear', id: toast.id });
    throw err instanceof Error ? err : new Error(message(err));
  }
}

/** Go to a conversation with a friend or a group (its chat tab opens too). */
export function openConversation(client: SocketClient, id: string): void {
  const tabs = getPrefs().chatTabs;
  if (!tabs.includes(id)) setPrefs({ chatTabs: [...tabs, id] });
  client.store.dispatch({ type: 'view', view: { kind: 'conversation', id } });
}

export const openDm = (client: SocketClient, peerId: string): void => openConversation(client, dmId(peerId));
export const openGroup = (client: SocketClient, id: string): void => openConversation(client, groupId(id));

/**
 * A friend's card: their conversation with its Info panel open, where how much you trust them is
 * set (the only place it's changed, BLG-202).
 */
export function openFriendCard(client: SocketClient, peerId: string): void {
  openDm(client, peerId);
  showPanelTab({ view: { kind: 'conversation', id: dmId(peerId) }, projects: client.store.getState().projects }, 'info');
}

/** Ask someone in your room to be friends (turning the network on first if it's off). */
export async function befriend(client: SocketClient, peerId: string, name: string): Promise<void> {
  const say = (text: string, level: 'success' | 'error'): void => client.store.dispatch({ type: 'toast', text, level });
  try {
    if (!client.store.getState().network.enabled) await quietly(client, client.api.network.setEnabled(true));
    await quietly(client, client.api.network['friends.addFromRoom'](peerId));
    say(`Sent ${name} a friend request. You’re friends once they accept`, 'success');
  } catch (err) {
    say(message(err), 'error');
  }
}

/**
 * Ask someone you share a channel with to be friends (BLG-1041). Offline, it waits on this Mac and
 * goes the next time you're both online (BLG-1080), and the toast says so.
 */
export async function askToBeFriends(client: SocketClient, peerId: string, name: string, ask?: () => Promise<unknown>): Promise<void> {
  const say = (text: string, level: 'success' | 'error'): void => client.store.dispatch({ type: 'toast', text, level });
  try {
    const result = await quietly(client, ask ? ask() : client.api.network['friends.ask'](peerId));
    const waiting = typeof result === 'object' && result !== null && 'waiting' in result && result.waiting === true;
    say(waiting ? `${name} is offline. Your friend request goes out the next time you’re both online` : `Sent ${name} a friend request. You’re friends once they accept`, 'success');
  } catch (err) {
    say(message(err), 'error');
  }
}

/** How answering a friend request went: the words said, and whether it failed. */
export interface OfferAnswer {
  readonly ok: boolean;
  readonly text: string;
}

/** What Accept says once it worked: friends now, or (their request had gone stale, BLG-1290) yours went to them. */
export function acceptedWords(result: unknown, name: string): string {
  if (typeof result !== 'object' || result === null || !('kind' in result) || result.kind !== 'asked_back') return `You and ${name} are friends now`;
  const waiting = 'waiting' in result && result.waiting === true;
  return waiting
    ? `${name}’s request had run out, so Beluga asked ${name} back. It goes the next time you’re both online`
    : `${name}’s request had run out, so Beluga asked ${name} back. You’re friends once their Beluga accepts it`;
}

/** Accept (or not now) a friend request from someone in your room: says how it went, and returns it. */
export async function answerOffer(client: SocketClient, peerId: string, name: string, accept: boolean): Promise<OfferAnswer> {
  try {
    const result = await quietly(client, client.api.network['friends.answerOffer'](peerId, accept));
    const text = accept ? acceptedWords(result, name) : '';
    if (accept) client.store.dispatch({ type: 'toast', text, level: 'success' });
    return { ok: true, text };
  } catch (err) {
    const text = message(err).replace(/^Something went wrong: /, '');
    client.store.dispatch({ type: 'toast', text, level: 'error' });
    return { ok: false, text };
  }
}

/** The conversation on screen, if it's one with friends. */
export const useShownConversation = (): string | undefined => useApp((st) => (st.view.kind === 'conversation' ? st.view.id : undefined));

/** Something short in this window ("Copied the link"). */
export function useSay(): (text: string, level?: 'info' | 'success' | 'warn' | 'error') => void {
  const { client } = useBeluga();
  return (text, level = 'success') => client.store.dispatch({ type: 'toast', text, level });
}

export const errorText = message;
