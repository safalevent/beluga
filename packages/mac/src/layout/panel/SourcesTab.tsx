import { useEffect, useState } from 'react';
import type { AskChatSource } from '@beluga/core/assistant/ask-sources.js';
import { resolveChat } from '@beluga/core/chat-links/resolve.js';
import { activeAssistantChannel, assistantChannel } from '@beluga/shared/assistant.js';
import { parseChatRef } from '@beluga/shared/chat-ref.js';
import { Empty } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openChatView } from '../../lib/chat-links.js';
import k from './sources.module.css';

/** How long after the chat changes its Sources are asked again (an answer streams in many small steps). */
const REFRESH_MS = 300;

/**
 * An Ask chat's Sources (BLG-64, mock-up C): the chats its answer used, in the order it cites them,
 * then the ones read but not cited yet. The daemon derives the list (assistant.sources); this only
 * draws it, and asks again while the answer streams. Open goes to the chat at the cited message.
 */
export function SourcesTab() {
  const api = useApi();
  const actions = useActions();
  const { ui, client } = useBeluga();
  const chat = useApp((st) => (st.view.kind === 'assistant' ? (st.view.chat ?? st.assistant.active) : undefined));
  // What changes as the answer streams: its cards' words and steps.
  const pulse = useApp((st) => {
    const channel = chat ? assistantChannel(chat) : activeAssistantChannel(st.assistant);
    return st.log
      .filter((l) => l.channel === channel && l.type === 'agent')
      .map((l) => (l.type === 'agent' ? `${l.id}:${l.status}:${l.text?.length ?? 0}:${l.steps.length}` : ''))
      .join('|');
  });
  const [sources, setSources] = useState<readonly AskChatSource[] | undefined>(undefined);
  useEffect(() => {
    if (!chat) return;
    let alive = true;
    const t = setTimeout(() => {
      api.assistant
        .sources(chat)
        .then((got) => alive && setSources(got as AskChatSource[]))
        .catch(() => alive && setSources([]));
    }, REFRESH_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [api, chat, pulse]);

  const open = (source: AskChatSource): void => {
    const ref = parseChatRef(source.ref);
    const view = ref ? resolveChat(client.store.getState(), ref).view : undefined;
    if (!ref || !view) return;
    openChatView(actions, view);
    if (source.pos || source.ts) ui.patch({ chatJump: { channel: ref.channel, ...(source.pos ? { id: source.pos } : {}), ts: source.ts ? Date.parse(source.ts) : 0, at: Date.now() } });
  };

  if (!sources) return null;
  if (!sources.length) return <Empty icon="link" title="No sources yet" detail="The chats this answer uses show here as it reads them." />;
  return (
    <ol className={k.list} aria-label="Sources">
      {sources.map((src, i) => (
        <li key={src.ref} className={k.source} data-cited={src.cited || undefined}>
          <div className={k.head}>
            <span className={k.n}>{src.cited ? i + 1 : '·'}</span>
            <span className={k.title}>{src.title ?? src.ref}</span>
            <button type="button" className={k.open} onClick={() => open(src)} aria-label={`Open ${src.title ?? 'chat'}`}>
              Open
            </button>
          </div>
          <div className={k.meta}>
            {[src.project, src.ts ? new Date(src.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : undefined, src.archived ? 'archived' : undefined, src.cited ? undefined : 'read, not cited yet'].filter(Boolean).join(' · ')}
          </div>
          {src.excerpt ? <blockquote className={k.excerpt}>{src.excerpt}</blockquote> : null}
        </li>
      ))}
    </ol>
  );
}
