import { mkdtempSync } from 'node:fs';
import { reportBackOf } from '../chat-work/launch.js';
import os from 'node:os';
import path from 'node:path';
import { pretendSystem } from '../gateway/demo-system.js';
import { belugaHome } from '../home.js';
import { boardOf } from '../board/registry.js';
import { plansOf } from '../plans/registry.js';
import type { Session } from '../session.js';
import type { Store } from '../store.js';
import { MacAssistant, type MovedChat } from './assistant.js';
import { attachAssistant, detachAssistant } from './registry.js';

/**
 * Start "Your Mac" for the daemon (the Mac app's Beluga): its folder in ~/.beluga/assistant, its
 * history loaded. The demo's lives in a temporary folder and looks at a pretend Mac.
 */
export function launchAssistant(host: { readonly session: Session; readonly store: Store; readonly demo: boolean }): () => void {
  const { session, store } = host;
  const dir = host.demo ? mkdtempSync(path.join(os.tmpdir(), 'beluga-demo-assistant-')) : path.join(belugaHome(), 'assistant');
  const assistant = new MacAssistant({
    store,
    dir,
    selfId: () => session.selfId,
    ...(host.demo ? { system: pretendSystem() } : {}),
    // Started from a chat: the worktree reports back there (BLG-1172).
    startWorktree: async (projectId, message, { chat, ...opts }) => {
      const ws = await session.workspaces?.startWorktree(projectId, message, (p, rule, project) => session.nameTask(p, rule, project), { ...opts, quiet: true });
      if (ws && chat) reportBackOf(session)?.started(ws.id, { chat });
      return ws;
    },
    startTask: async (key, chat) => {
      const board = boardOf(session);
      if (!board) throw new Error('Tasks need the Beluga app');
      if (chat) board.checkFree(key, chat);
      const wsId = await board.start(key, { claude: true, quiet: true });
      if (chat) reportBackOf(session)?.started(wsId, { chat, key: board.board.need(key).key });
      return wsId;
    },
    startPlan: async (projectId, goal) => {
      const plans = plansOf(session);
      if (!plans) throw new Error('Plans need the Beluga app');
      return plans.create({ projectId, goal }, { quiet: true });
    },
    viewIn: (channel) => session.host.viewIn(channel),
    archiveWorktree: async (id, chat) => {
      if (!session.workspaces) throw new Error('Archiving needs the Beluga app');
      if (chat) await session.workspaces.askEndSummary(id, 'archive', chat);
      return session.workspaces.archive(id);
    },
  });
  attachAssistant(session, assistant);
  // The `yourMacInChats` proposal: once it's on and the projects are in, your chats move into Chats (once each).
  let ready = false;
  const moveWhenReady = (): void => {
    const st = store.getState();
    const now = st.prefs.yourMacInChats && st.projectsLoaded && Boolean(session.workspaces);
    if (now && !ready) void assistant.moveToChats((c) => intoChats(session, c)).catch((err) => console.warn(`[assistant] moving chats into Chats: ${err instanceof Error ? err.message : String(err)}`));
    ready = now;
  };
  const unwatch = store.subscribe(moveWhenReady);
  moveWhenReady();
  return () => {
    unwatch();
    detachAssistant(session);
    assistant.stop();
  };
}

/** One of Your Mac's chats as a plain chat in Chats: in its folder, with its history (under its new channel), session and agent → its id. */
async function intoChats(session: Session, chat: MovedChat): Promise<string> {
  const ctl = session.workspaces;
  if (!ctl) throw new Error('Chats need the Beluga app');
  const ws = await ctl.manager.createStandaloneChat(chat.title, chat.dir);
  if (chat.agent) ctl.manager.setAgent(ws.id, chat.agent);
  if (chat.sessionId) ctl.manager.rememberSession(ws.id, chat.sessionId, chat.runtime);
  const channel = `ws:${ws.id}`;
  ctl.manager.saveHistory(ws.id, chat.items.map((item) => ({ ...item, channel })));
  await ctl.refresh();
  return ws.id;
}
