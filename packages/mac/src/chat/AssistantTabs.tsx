import { useEffect } from 'react';
import { ASSISTANT_TITLE, type AssistantChat, assistantChatTitle } from '@beluga/shared/assistant.js';
import { Icon } from '../components/Icon.js';
import { ActionsContext } from '../components/SpecMenu.js';
import { chatLinkItems } from '../lib/chat-links.js';
import { IconButton, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { sameDeep } from '../lib/stable.js';
import { signalOf } from '../layout/attention-model.js';
import { SignalMark } from '../layout/signal-marks.js';
import s from './assistant-tabs.module.css';
import { thisComputer } from '../lib/os-words.js';

/**
 * The chats Your Mac still has (core/assistant), as tabs: Ask chats, and a whale run's while it's
 * open. The chats you start are in Chats. × deletes one for good (after asking: its messages, here
 * and on the phone, and Claude's memory of it go; there's no archive).
 */
export function AssistantTabs() {
  const api = useApi();
  const actions = useActions();
  const { client } = useBeluga();
  const all = useApp((st) => st.assistant.chats, sameDeep);
  const active = useApp((st) => st.assistant.active);
  const shown = useApp((st) => (st.view.kind === 'assistant' ? st.view.chat : undefined));
  // A chat this window went to (a tab, a notification) is the one open everywhere.
  useEffect(() => {
    if (shown && shown !== active && all.some((c) => c.id === shown)) api.assistant.openChat(shown).catch(() => undefined);
  }, [shown, active, all, api]);
  // Your Mac's own page (no chat named): what you write there starts a chat in Chats.
  const open = shown;
  // A sentinel run's chat is its run's (BLG-566): a tab only while it's the one open (Open Chat on the run).
  const chats = all.filter((c) => !c.auto || c.id === open);
  if (!open || !chats.length) return null;
  const fail = (err: unknown): void => toast(client, err instanceof Error ? err.message : String(err), 'error');
  return (
    <div className={s.bar} role="tablist" aria-label={`${ASSISTANT_TITLE}’s chats`}>
      <div className={s.tabs}>
        {chats.map((c) => (
          <ChatTab key={c.id} chat={c} open={c.id === open} onOpen={() => actions.run({ type: 'view', view: { kind: 'assistant', chat: c.id } })} onDelete={(title) => confirmDelete(title, () => api.assistant.deleteChat(c.id).catch(fail))} />
        ))}
      </div>
    </div>
  );
}

function ChatTab({ chat, open, onOpen, onDelete }: { chat: AssistantChat; open: boolean; onOpen: () => void; onDelete: (title: string) => void }) {
  const title = useApp((st) => assistantChatTitle(chat.channel, st.log));
  const signal = useApp((st) => signalOf(st, chat.channel), sameDeep);
  const { client } = useBeluga();
  const tab = (
    <div className={cx(s.tab, open && s.tabOn)}>
      <Tip label={signal.tip || title}>
        <button type="button" role="tab" aria-selected={open} className={s.tabMain} onClick={onOpen}>
          <Icon name={chat.auto ? 'sentinel' : 'chat'} size={12} className={s.tabIcon} />
          <span className={s.tabTitle}>{title}</span>
          {open ? null : <SignalMark signal={signal} />}
        </button>
      </Tip>
      <IconButton size="small" icon="x" label="Delete this chat" className={s.close} onClick={() => onDelete(title)} />
    </div>
  );
  return <ActionsContext items={() => chatLinkItems(client.store.getState(), client, chat.channel)}>{tab}</ActionsContext>;
}

function confirmDelete(title: string, run: () => void): void {
  openSheet({
    kind: 'confirm',
    title: `Delete “${title}”?`,
    message: `Its messages go from ${thisComputer()} and your phone for good, and your agent forgets the conversation. Files it made stay in ${ASSISTANT_TITLE}’s folder.`,
    confirm: 'Delete Chat',
    destructive: true,
    run,
  });
}
