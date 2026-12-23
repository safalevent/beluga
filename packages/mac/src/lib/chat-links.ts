import type { ResolvedChat } from '@beluga/core/chat-links/resolve.js';
import type { AppState, View } from '@beluga/core/store.js';
import { type ChatRef, chatLink, chatLinkAnswer, formatChatRef } from '@beluga/shared/chat-ref.js';
import type { ActionItem } from '../components/SpecMenu.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { useActions } from './actions.js';
import { toast } from './beluga.js';
import { openSheet } from './sheets.js';
import { sayFailed } from './step-attempt.js';
import { copyText } from './copy.js';

type Actions = Pick<ReturnType<typeof useActions>, 'run'>;

/** Goes to a chat by the view chats.resolve gave it, the way a click on its sidebar row does. */
export function openChatView(actions: Actions, view: View): void {
  if (view.kind === 'workspace') actions.run({ type: 'open_ws', id: view.id, tab: view.tab });
  else if (view.kind === 'shared') actions.run({ type: 'open_shared', owner: view.owner, id: view.id, tab: view.tab });
  else actions.run({ type: 'view', view });
}

/**
 * Opens a chat's link (a deep link, or one in a message): asks the daemon, as the window may have
 * just launched. A friend's chat offers to knock; an unknown or removed one says so.
 */
export async function openChatLink(client: SocketClient, actions: Actions, ref: ChatRef): Promise<void> {
  const text = formatChatRef(ref);
  if (!text) return;
  const chat = (await client.api.chats.resolve(text).catch(() => null)) as ResolvedChat | null;
  const answer = chatLinkAnswer(chat);
  if (chat?.knock) return askToKnock(client, text, chat.knock);
  // In a dialog: this window draws no toasts, and a link that does nothing looks broken.
  if (answer.say) openSheet({ kind: 'confirm', icon: 'lock', title: 'You can’t open this chat', message: answer.say, confirm: 'OK', cancel: false, run: () => undefined });
  if (answer.opens && chat?.view) openChatView(actions, chat.view);
}

/** A friend's chat that isn't shared with you: knock, or see that you did. Their Beluga tells nothing of it before they let you in. */
function askToKnock(client: SocketClient, ref: string, { name, waiting }: NonNullable<ResolvedChat['knock']>): void {
  if (waiting) {
    openSheet({ kind: 'confirm', icon: 'hand', title: `Waiting for ${name} to let you in`, message: `You knocked. The chat opens here if ${name} says yes soon, and you get a notification when they answer. After a day the knock goes away.`, confirm: 'Take Back', cancel: 'Close', run: () => void client.api.chats.cancelKnock(waiting).catch((err: unknown) => sayFailed('Couldn’t take it back', err)) });
    return;
  }
  openSheet({
    kind: 'confirm',
    icon: 'hand',
    title: `This chat is on ${name}’s computer`,
    message: `It isn’t shared with you. Knock to ask ${name} to let you in. ${name} sees that you asked, and decides.`,
    confirm: 'Knock',
    run: () =>
      void client.api.chats.knock(ref).then(
        () => openSheet({ kind: 'confirm', icon: 'hand', title: `You knocked on ${name}’s chat`, message: `You get a notification when ${name} answers.`, confirm: 'OK', cancel: false, run: () => undefined }),
        (err: unknown) => sayFailed('Couldn’t knock', err),
      ),
  });
}

/** "Copy Chat Link" for a row's menu (beside a worktree's own Copy Link, BLG-878, which copies its worktree: ref): none for a chat with no address. */
export function chatLinkItems(state: AppState, client: SocketClient, channel: string): ActionItem[] {
  const link = chatLink({ owner: state.selfId, channel });
  if (!link) return [];
  return [{ label: 'Copy Chat Link', icon: 'link', onSelect: () => void copyText(link).then(() => toast(client, 'Link copied', 'success')) }];
}
