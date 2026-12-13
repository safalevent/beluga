/**
 * The order of the sidebar's Inbox, for the Mac and the phone alike (the `inboxNewChats` setting).
 * Browser-safe.
 */

/** Where a chat that newly comes to the Inbox goes. `bottom`: the one that waited longest is first. */
export const INBOX_NEW_CHATS = ['top', 'bottom'] as const;
export type InboxNewChats = (typeof INBOX_NEW_CHATS)[number];
export const INBOX_NEW_CHATS_DEFAULT: InboxNewChats = 'top';

export interface InboxPlace {
  /** It needs you: an approval, a question, a stuck plan. */
  readonly handRaised: boolean;
  /** When it came to the Inbox, or last had news there. 0: nothing ever happened in it (a friend's chat with no message yet). */
  readonly sortAt: number;
}

/**
 * Sorts the Inbox. What needs you is above the rest whatever the setting: that orders the chats
 * inside each of the two groups. A chat where nothing ever happened waits for nothing: last either way.
 */
export function inboxOrder(newChats: InboxNewChats | undefined): (a: InboxPlace, b: InboxPlace) => number {
  const byTime = newChats === 'bottom' ? (a: InboxPlace, b: InboxPlace) => since(a) - since(b) : (a: InboxPlace, b: InboxPlace) => b.sortAt - a.sortAt;
  return (a, b) => Number(b.handRaised) - Number(a.handRaised) || byTime(a, b);
}

const since = (c: InboxPlace): number => c.sortAt || Number.MAX_SAFE_INTEGER;

/**
 * The phone's chats (newest first, as the daemon reads them) in the Inbox's order. One without
 * `inboxAt` waits for nothing. With new chats at the top: as they came.
 */
export function inInboxOrder<C extends { readonly needsYou?: boolean | undefined; readonly inboxAt?: number | undefined }>(chats: readonly C[], newChats: InboxNewChats | undefined): C[] {
  if (newChats !== 'bottom') return [...chats];
  const order = inboxOrder(newChats);
  const place = (c: C): InboxPlace => ({ handRaised: c.needsYou ?? false, sortAt: c.inboxAt ?? 0 });
  return [...chats].sort((a, b) => order(place(a), place(b)));
}
