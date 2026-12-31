import { type CSSProperties, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { View } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { withStarters } from '@beluga/shared/starters.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Empty } from '../components/ui.js';
import { MenuSheet } from '../dialogs/MenuSheet.js';
import { type PaneClient, paneClient } from '../layout/split/pane-client.js';
import { SplitPaneProvider, UiStore, useBeluga } from '../lib/beluga.js';
import { ChatView } from '../views/ChatView.js';
import { CodeRefs, InPlugin } from './code-refs.js';
import s from './plugins.module.css';

/**
 * Beluga's own chat, whole (its messages, steps, questions, approvals, queue and message box), where
 * a plugin wants it: over the spot a page keeps free (`beluga.chat`), or inside a mod (`beluga.ui.Chat`).
 * It is the pane of a split view (layout/split): the window's state, but its page is this chat.
 */

export interface PluginChatProps {
  /** The chat; left out, a new one, which starts with the first message. */
  readonly chat?: string | undefined;
  /** Where a new one starts: a project's id, or none. */
  readonly project?: string | undefined;
  /** What goes with each message you send from here, for the agent: a chip under your words, as a starter prompt is. */
  readonly note?: { readonly title: string; readonly text: string } | undefined;
  /** The plugin's own codes ("I-12"): a click on one in the chat calls `onRef`. */
  readonly refs?: readonly string[] | undefined;
  readonly onRef?: ((code: string) => void) | undefined;
  /** A new chat has started: its id. */
  readonly onStart?: ((chat: string) => void) | undefined;
  /** Words to put in its box, once for each `n`. */
  readonly write?: { readonly n: number; readonly text: string } | undefined;
  readonly onWritten?: (() => void) | undefined;
  /** The folder a new one works in (no project). */
  readonly dir?: string | undefined;
  /** What it says while nothing is in it. */
  readonly empty?: { readonly title: string; readonly detail: string } | undefined;
}

const viewFor = (chat: string | undefined, project: string | undefined): View => (chat ? { kind: 'workspace', id: chat, tab: 'chat' } : { kind: 'draft', projectId: project ?? 'chats', back: { kind: 'overview' } });

export function PluginChat(props: PluginChatProps) {
  const { home, ui: outer } = useBeluga();
  const { chat, project, write, refs } = props;
  const now = useRef(props);
  now.current = props;
  const written = useRef(0);
  const pane = useRef<PaneClient | undefined>(undefined);
  pane.current ??= paneClient(sending(home, now, (view) => pane.current?.setView(view)), viewFor(chat, project), (view) => home.store.dispatch({ type: 'view', view }));
  // Its own box and menus; the palette, Settings and the bell stay the window's.
  const ui = useMemo(() => new UiStore(outer.windowStore), [outer]);
  useEffect(() => {
    pane.current!.setView(viewFor(chat, project));
    // Its whole conversation, as opening it does.
    if (chat) void home.api.workspaces.load(chat).catch(() => undefined);
  }, [home, chat, project]);
  useEffect(() => {
    const it = pane.current!;
    it.revive();
    ui.attach();
    return () => {
      it.dispose();
      ui.dispose();
    };
  }, [ui]);
  useEffect(() => {
    // Once for each, also when the chat is drawn anew.
    if (!write?.text || written.current === write.n) return;
    written.current = write.n;
    const { buffer } = ui.get();
    const text = buffer.trim() ? `${buffer.trimEnd()} ${write.text}` : write.text;
    ui.patch({ buffer: text, cursor: text.length });
    now.current.onWritten?.();
  }, [write?.n]);
  // Not one of this computer's chats (any more). The list comes with the first state, so it is never only late.
  const gone = useSyncExternalStore(home.store.subscribe, () => Boolean(chat) && !findWorkspace(home.store.getState().projects, chat!));
  // The same object while the codes are the same: another one draws every message again.
  const known = refs?.join(' ') ?? '';
  const codes = useMemo(() => {
    if (!known) return undefined;
    const all = new Set(known.split(' '));
    return { has: (code: string) => all.has(code), open: (code: string) => now.current.onRef?.(code) };
  }, [known]);
  const { title, detail } = props.empty ?? {};
  const place = useMemo(() => (title && detail ? { empty: { title, detail } } : {}), [title, detail]);
  return (
    <InPlugin.Provider value={place}>
    <CodeRefs.Provider value={codes}>
      <SplitPaneProvider client={pane.current.client} ui={ui}>
        <div className={s.chat} data-plugin-chat={chat ?? ''}>
          {gone ? <Empty icon="chat" title="This chat is gone" detail="It was deleted, or it is on another computer." /> : <ChatView />}
        </div>
        {/* Its menus act on its chat: drawn with its state. */}
        <MenuSheet />
      </SplitPaneProvider>
    </CodeRefs.Provider>
    </InPlugin.Provider>
  );
}

/** The window's client, whose messages carry the plugin's note, and whose new chat opens here and not in the window. */
function sending(home: SocketClient, now: { readonly current: PluginChatProps }, show: (view: View) => void): SocketClient {
  const noted = (text: string): string => {
    const { note } = now.current;
    return note?.text.trim() ? withStarters(text, [{ title: note.title, body: note.text }]) : text;
  };
  const session = over(home.api.session, { submit: (text: string, opts?: object) => home.api.session.submit(noted(text), opts as never) });
  const workspaces = over(home.api.workspaces, {
    startChat: async (projectId: string, text: string, dir?: string | null, opts?: object) => {
      const made = await home.api.workspaces.startChat(projectId, noted(text), dir ?? now.current.dir ?? null, { ...opts, stay: true } as never);
      const id = (made as { id?: string } | undefined)?.id;
      if (id && findWorkspace(home.store.getState().projects, id)) show({ kind: 'workspace', id, tab: 'chat' });
      if (id) now.current.onStart?.(id);
      return made;
    },
  });
  const api = over(home.api, { session, workspaces });
  return over(home, { api });
}

/** An object with some of its parts replaced; its methods keep their own `this`. */
function over<T extends object>(target: T, parts: Record<string, unknown>): T {
  return new Proxy(target, {
    get(of, prop) {
      if (typeof prop === 'string' && Object.hasOwn(parts, prop)) return parts[prop];
      const value = Reflect.get(of, prop, of) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(of) : value;
    },
  });
}

export interface SpotRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The chat over the spot a page keeps for it. `under`: something of the page (a dialog, a menu) is over the spot, so the chat goes behind the page, which lets it show through. */
export function ChatAt({ rect, away, under, still, ...chat }: PluginChatProps & { readonly rect: SpotRect; readonly away: boolean; readonly under: boolean; readonly still: boolean }) {
  return (
    // Never past the page's edge (plugins.module.css): all of an approval is on the screen, or none of it.
    <div className={s.chatAt} data-unseen={away || undefined} data-under={under || undefined} data-still={still || undefined} style={{ '--x': `${rect.x}px`, '--y': `${rect.y}px`, '--w': `${rect.width}px`, '--h': `${rect.height}px` } as CSSProperties}>
      <PluginChat {...chat} />
    </div>
  );
}
